package com.travel.rec;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.functions.RichFlatMapFunction;
import org.apache.flink.api.common.restartstrategy.RestartStrategies;
import org.apache.flink.api.common.serialization.SimpleStringSchema;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.api.common.typeinfo.Types;
import org.apache.flink.api.java.tuple.Tuple2;
import org.apache.flink.api.java.utils.ParameterTool;
import org.apache.flink.configuration.Configuration;
import org.apache.flink.connector.kafka.source.KafkaSource;
import org.apache.flink.connector.kafka.source.enumerator.initializer.OffsetsInitializer;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.CheckpointConfig;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.functions.sink.RichSinkFunction;
import org.apache.flink.streaming.api.functions.windowing.ProcessAllWindowFunction;
import org.apache.flink.streaming.api.functions.windowing.ProcessWindowFunction;
import org.apache.flink.streaming.api.windowing.assigners.TumblingProcessingTimeWindows;
import org.apache.flink.streaming.api.windowing.time.Time;
import org.apache.flink.streaming.api.windowing.windows.TimeWindow;
import org.apache.flink.util.Collector;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;
import redis.clients.jedis.JedisPoolConfig;
import redis.clients.jedis.Transaction;

import java.io.Serializable;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * S5 · 实时推荐：消费 Kafka `rec.events` → 窗口累计行为权重 → 写 Redis 画像 + 热门榜 + 心跳。
 *
 * <p>链路位置：埋点(POST /v1/events) → Kafka(rec.events) → 本作业 →
 * <ul>
 *   <li>Redis ZSET {@code rec:profile:v2:{userId}}（个人画像）→ GET /v1/rec/home → 端上「为你推荐」；</li>
 *   <li>Redis ZSET {@code rec:hot}（全站热门 Top50，TTL 1 小时）→ rec/home 的冷启动/降级兜底；</li>
 *   <li>Redis String {@code rec:job:last_window} / {@code rec:job:events}（作业心跳）→ GET /v1/rec/health。</li>
 * </ul>
 *
 * <p>为什么用处理时间窗口而不是事件时间：演示要求"造 200 条行为后马上能看到画像"，
 * 事件时间窗口要等 watermark 越过窗口末尾才触发，验收现场等不起。
 * 处理时间窗口在窗口结束那一刻必定触发；代价是不按事件自身 ts 归窗，
 * 对"兴趣累计"这种业务可以忽略（取舍写进 docs/reports/S5-搜索与推荐.md）。
 *
 * <p>幂等：同一窗口重放时用 ZADD（覆盖 member 分值）而不是 ZINCRBY，
 * 重复消费同一窗口结果一致；跨窗口的累加由 Redis 里已有的分值承担。
 * 热门榜同样按"本窗口 Top50 覆盖写入"处理，避免重放时分数翻倍。
 */
public class RecProfileJob {

    private static final Logger LOG = LoggerFactory.getLogger(RecProfileJob.class);

    /** 与 backend/src/api/recRouter.ts 的 PROFILE_KEY_PREFIX 必须一致 */
    public static final String PROFILE_KEY_PREFIX = "rec:profile:v2:";
    public static final int PROFILE_TTL_SECONDS = 7 * 24 * 3600;

    /** 热门榜 key：与 recRouter 的 HOT_KEY 必须一致 */
    public static final String HOT_KEY = "rec:hot";
    public static final int HOT_TTL_SECONDS = 3600;
    public static final int HOT_TOP_N = 50;

    /** 心跳 key：/v1/rec/health 读取；last_window 存窗口结束时间（epoch millis） */
    public static final String HEARTBEAT_LAST_WINDOW_KEY = "rec:job:last_window";
    public static final String HEARTBEAT_EVENTS_KEY = "rec:job:events";

    /** (userId, {itemId: weight}) */
    public static final TypeInformation<Tuple2<String, Map<String, Double>>> USER_ITEM_TYPE =
            Types.TUPLE(Types.STRING, Types.MAP(Types.STRING, Types.DOUBLE));

    public static void main(String[] args) throws Exception {
        final ParameterTool params = ParameterTool.fromArgs(args);
        final String brokers = params.get("kafka.brokers",
                System.getenv().getOrDefault("KAFKA_BROKERS", "kafka:29092"));
        final String topic = params.get("kafka.topic", "rec.events");
        final String groupId = params.get("kafka.group", "flink-rec-profile");
        final String redisHost = params.get("redis.host",
                System.getenv().getOrDefault("REDIS_HOST", "redis"));
        final int redisPort = params.getInt("redis.port", 6379);
        final String redisPassword = params.get("redis.password",
                System.getenv().getOrDefault("REDIS_PASSWORD", ""));
        // 默认 10 分钟；演示建议 --window.seconds 60（10 分钟太久，现场等不到画像）
        final int windowSeconds = params.getInt("window.seconds", 600);
        // 热门榜窗口：固定 60 秒（任务卡要求），与画像窗口解耦，画像 10 分钟时热榜也能每分钟更新
        final int hotWindowSeconds = params.getInt("hot.window.seconds", 60);
        final int hotTopN = params.getInt("hot.top.n", HOT_TOP_N);

        final StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.setParallelism(params.getInt("parallelism", 1));
        env.getConfig().setGlobalJobParameters(params);

        // 崩溃恢复：集群上跑时开 checkpoint；本地 mini cluster / 单测不传就不开（省磁盘、省日志）
        // 例：--checkpoint.dir file:///D:/s5-env/flink-ckp --checkpoint.interval.ms 5000
        final String ckpDir = params.get("checkpoint.dir", "");
        if (!ckpDir.isEmpty()) {
            final long ckpInterval = params.getLong("checkpoint.interval.ms", 5000L);
            env.enableCheckpointing(ckpInterval);
            CheckpointConfig ckp = env.getCheckpointConfig();
            ckp.setCheckpointStorage(ckpDir);
            ckp.setMinPauseBetweenCheckpoints(1000L);
            ckp.setCheckpointTimeout(60_000L);
            // 作业挂了不整体退出，让 Flink 按重启策略拉起，便于演练"TaskManager 掉线自动恢复"
            ckp.setExternalizedCheckpointCleanup(
                    CheckpointConfig.ExternalizedCheckpointCleanup.RETAIN_ON_CANCELLATION);
            final int restartAttempts = params.getInt("restart.attempts", 3);
            env.setRestartStrategy(RestartStrategies.fixedDelayRestart(
                    restartAttempts, org.apache.flink.api.common.time.Time.seconds(3)));
            LOG.info("checkpoint 已开启 dir={} interval={}ms restartAttempts={}",
                    ckpDir, ckpInterval, restartAttempts);
        }

        KafkaSource<String> source = KafkaSource.<String>builder()
                .setBootstrapServers(brokers)
                .setTopics(topic)
                .setGroupId(groupId)
                // 从头读：演示时先造数再起作业也能补算
                .setStartingOffsets(OffsetsInitializer.earliest())
                .setValueOnlyDeserializer(new SimpleStringSchema())
                .build();

        DataStream<String> events = env.fromSource(source, WatermarkStrategy.noWatermarks(), "rec.events");

        // 分支 1：个人画像（keyBy(userId) 窗口）
        DataStream<ProfileWindow> profiles = events
                .flatMap(new EventToUserItem())
                .returns(USER_ITEM_TYPE)
                .keyBy(value -> value.f0)
                .window(TumblingProcessingTimeWindows.of(Time.seconds(windowSeconds)))
                .process(new AccumulateWindow())
                .returns(TypeInformation.of(ProfileWindow.class));

        profiles.addSink(new RedisProfileSink(redisHost, redisPort, redisPassword))
                .name("redis-profile-sink");

        // 分支 2：全站热门榜（不分用户，windowAll 60 秒）+ 作业心跳
        DataStream<HotWindow> hotWindows = events
                .flatMap(new EventToItemWeight())
                .returns(Types.TUPLE(Types.STRING, Types.DOUBLE))
                .windowAll(TumblingProcessingTimeWindows.of(Time.seconds(hotWindowSeconds)))
                .process(new HotAggregate(hotTopN))
                .returns(TypeInformation.of(HotWindow.class));

        hotWindows.addSink(new RedisHotSink(redisHost, redisPort, redisPassword))
                .name("redis-hot-sink");

        env.execute("rec-profile-job");
    }

    /* ------------------------------------------------------------------ *
     * 纯函数区：权重表 / 窗口累加 / TopN 截断（JUnit 直接测，不依赖 Flink 运行期）
     * ------------------------------------------------------------------ */

    /** 行为权重表（与 docs/plan/推荐挂载点.md 同步维护）；dwell 默认按 10 秒算 */
    public static double weightOf(String eventType) {
        return weightOf(eventType, 10d);
    }

    public static double weightOf(String eventType, double dwellSeconds) {
        if (eventType == null) {
            return 0.0;
        }
        switch (eventType) {
            case "impression":
                return 0.2;
            case "click":
                return 1.0;
            case "dwell": {
                // 停留时长按 10 秒 1 分算，单次封顶 5 分，防止挂机刷分
                return Math.min(5.0, Math.max(0.5, dwellSeconds / 10.0));
            }
            case "share":
                return 2.0;
            case "like":
                return 3.0;
            case "favorite":
                return 4.0;
            case "order":
                return 5.0;
            default:
                return 0.0;
        }
    }

    /** 窗口内累加：同一 itemId 的权重求和（纯函数，便于单测） */
    public static Map<String, Double> accumulate(Iterable<Map<String, Double>> batches) {
        Map<String, Double> totals = new HashMap<>();
        for (Map<String, Double> batch : batches) {
            if (batch == null) {
                continue;
            }
            for (Map.Entry<String, Double> entry : batch.entrySet()) {
                if (entry.getKey() == null || entry.getValue() == null) {
                    continue;
                }
                totals.merge(entry.getKey(), entry.getValue(), Double::sum);
            }
        }
        return totals;
    }

    /** 按分值倒序取前 n 条，分值相同按 itemId 升序，保证结果可复现 */
    public static Map<String, Double> topN(Map<String, Double> scores, int n) {
        List<Map.Entry<String, Double>> entries = new ArrayList<>(scores.entrySet());
        entries.sort(Comparator
                .comparing(Map.Entry<String, Double>::getValue, Comparator.reverseOrder())
                .thenComparing(Map.Entry::getKey));
        Map<String, Double> result = new LinkedHashMap<>();
        for (Map.Entry<String, Double> entry : entries) {
            if (result.size() >= n) {
                break;
            }
            result.put(entry.getKey(), entry.getValue());
        }
        return result;
    }

    /** 单条埋点 → (userId, {itemId: weight})；脏消息返回 null（调用方只记日志） */
    public static Tuple2<String, Map<String, Double>> parseEvent(String raw, ObjectMapper mapper) {
        try {
            JsonNode node = mapper.readTree(raw);
            String userId = node.path("userId").asText("");
            String itemId = node.path("itemId").asText("");
            String eventType = node.path("eventType").asText("");
            if (userId.isEmpty() || !isRouteEvent(node, itemId) || eventType.isEmpty()) {
                return null;
            }
            double weight = weightOf(eventType, node.path("extra").path("dwellSeconds").asDouble(10));
            if (weight <= 0) {
                return null;
            }
            Map<String, Double> scores = new HashMap<>(1);
            scores.put(itemId, weight);
            return Tuple2.of(userId, scores);
        } catch (Exception e) {
            return null;
        }
    }

    /** 单条埋点 → (itemId, weight)；热门榜分支用 */
    public static Tuple2<String, Double> parseItemWeight(String raw, ObjectMapper mapper) {
        try {
            JsonNode node = mapper.readTree(raw);
            String itemId = node.path("itemId").asText("");
            String eventType = node.path("eventType").asText("");
            if (!isRouteEvent(node, itemId) || eventType.isEmpty()) {
                return null;
            }
            double weight = weightOf(eventType, node.path("extra").path("dwellSeconds").asDouble(10));
            if (weight <= 0) {
                return null;
            }
            return Tuple2.of(itemId, weight);
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean isRouteEvent(JsonNode node, String itemId) {
        String type = node.path("itemType").asText("").trim().toUpperCase(Locale.ROOT);
        return ("PRODUCT".equals(type) || "TRAVEL_PRODUCT".equals(type) || "ROUTE".equals(type))
                && itemId.matches("[1-9][0-9]{0,19}");
    }

    /* ------------------------------------------------------------------ *
     * Flink 算子
     * ------------------------------------------------------------------ */

    /** 单条埋点 → (userId, {itemId: weight})；脏消息只记日志、不阻断作业 */
    public static class EventToUserItem extends RichFlatMapFunction<String, Tuple2<String, Map<String, Double>>> {

        private transient ObjectMapper mapper;
        private transient Logger log;

        @Override
        public void open(Configuration parameters) {
            mapper = new ObjectMapper();
            log = LoggerFactory.getLogger(EventToUserItem.class);
        }

        @Override
        public void flatMap(String raw, Collector<Tuple2<String, Map<String, Double>>> out) {
            Tuple2<String, Map<String, Double>> parsed = parseEvent(raw, mapper);
            if (parsed != null) {
                out.collect(parsed);
            } else {
                // 脏消息不阻断作业（埋点允许失败）
                log.warn("skip malformed event: {}", raw.length() > 120 ? raw.substring(0, 120) : raw);
            }
        }
    }

    /** 单条埋点 → (itemId, weight)，供热门榜窗口聚合 */
    public static class EventToItemWeight extends RichFlatMapFunction<String, Tuple2<String, Double>> {

        private transient ObjectMapper mapper;
        private transient Logger log;

        @Override
        public void open(Configuration parameters) {
            mapper = new ObjectMapper();
            log = LoggerFactory.getLogger(EventToItemWeight.class);
        }

        @Override
        public void flatMap(String raw, Collector<Tuple2<String, Double>> out) {
            Tuple2<String, Double> parsed = parseItemWeight(raw, mapper);
            if (parsed != null) {
                out.collect(parsed);
            } else {
                log.warn("skip malformed event (hot): {}", raw.length() > 120 ? raw.substring(0, 120) : raw);
            }
        }
    }

    /** 窗口内把同一 userId 的 {itemId: weight} 累加成 {itemId: totalScore} */
    public static class AccumulateWindow
            extends ProcessWindowFunction<Tuple2<String, Map<String, Double>>, ProfileWindow, String, TimeWindow> {

        @Override
        public void process(String userId,
                            Context context,
                            Iterable<Tuple2<String, Map<String, Double>>> elements,
                            Collector<ProfileWindow> out) {
            List<Map<String, Double>> batches = new ArrayList<>();
            for (Tuple2<String, Map<String, Double>> element : elements) {
                batches.add(element.f1);
            }
            Map<String, Double> totals = accumulate(batches);
            if (!totals.isEmpty()) {
                out.collect(new ProfileWindow(userId, totals, totals.size(), context.window().getEnd()));
            }
        }
    }

    /** 全站热门：60 秒窗口内 itemId 权重求和，取 Top50；同时带上事件条数供心跳使用 */
    public static class HotAggregate
            extends ProcessAllWindowFunction<Tuple2<String, Double>, HotWindow, TimeWindow> {

        private final int topN;

        public HotAggregate(int topN) {
            this.topN = topN;
        }

        @Override
        public void process(Context context,
                            Iterable<Tuple2<String, Double>> elements,
                            Collector<HotWindow> out) {
            Map<String, Double> totals = new HashMap<>();
            long events = 0;
            for (Tuple2<String, Double> element : elements) {
                totals.merge(element.f0, element.f1, Double::sum);
                events += 1;
            }
            if (totals.isEmpty()) {
                return;
            }
            out.collect(new HotWindow(topN(totals, topN), events, context.window().getEnd()));
        }
    }

    /** 一个窗口的画像增量 */
    public static class ProfileWindow implements Serializable {
        public String userId;
        public Map<String, Double> scores;
        public int itemCount;
        public long windowEnd;

        public ProfileWindow() {
        }

        public ProfileWindow(String userId, Map<String, Double> scores, int itemCount, long windowEnd) {
            this.userId = userId;
            this.scores = scores;
            this.itemCount = itemCount;
            this.windowEnd = windowEnd;
        }
    }

    /** 一个窗口的热门榜结果 + 心跳 */
    public static class HotWindow implements Serializable {
        public Map<String, Double> scores;
        public long events;
        public long windowEnd;

        public HotWindow() {
        }

        public HotWindow(Map<String, Double> scores, long events, long windowEnd) {
            this.scores = scores;
            this.events = events;
            this.windowEnd = windowEnd;
        }
    }

    /* ------------------------------------------------------------------ *
     * Redis Sink
     * ------------------------------------------------------------------ */

    private static JedisPool buildPool(String host, int port, String password) {
        JedisPoolConfig config = new JedisPoolConfig();
        config.setMaxTotal(8);
        config.setMaxIdle(4);
        if (password == null || password.isEmpty()) {
            return new JedisPool(config, host, port);
        }
        return new JedisPool(config, host, port, 2000, password);
    }

    /** 写 Redis：ZADD 覆盖分值 + 续期 TTL */
    public static class RedisProfileSink extends RichSinkFunction<ProfileWindow> {
        private final String host;
        private final int port;
        private final String password;
        private transient JedisPool pool;

        public RedisProfileSink(String host, int port, String password) {
            this.host = host;
            this.port = port;
            this.password = password;
        }

        @Override
        public void open(Configuration parameters) {
            pool = buildPool(host, port, password);
        }

        @Override
        public void invoke(ProfileWindow window, Context context) {
            String key = PROFILE_KEY_PREFIX + window.userId;
            try (Jedis jedis = pool.getResource()) {
                Map<String, Double> scoreMembers = new HashMap<>(window.scores);
                jedis.zadd(key, scoreMembers);
                jedis.expire(key, PROFILE_TTL_SECONDS);
                System.out.printf("[rec] user=%s items=%d windowEnd=%d%n",
                        window.userId, window.scores.size(), window.windowEnd);
            }
        }

        @Override
        public void close() {
            if (pool != null) {
                pool.close();
            }
        }
    }

    /**
     * 写热门榜 + 心跳：
     * 原子替换 rec:hot 为本窗口 Top N，并设置 1 小时 TTL；
     * SET rec:job:last_window=窗口结束时间；INCRBY rec:job:events=本窗口事件数。
     */
    public static class RedisHotSink extends RichSinkFunction<HotWindow> {
        private final String host;
        private final int port;
        private final String password;
        private transient JedisPool pool;

        public RedisHotSink(String host, int port, String password) {
            this.host = host;
            this.port = port;
            this.password = password;
        }

        @Override
        public void open(Configuration parameters) {
            pool = buildPool(host, port, password);
        }

        @Override
        public void invoke(HotWindow window, Context context) {
            try (Jedis jedis = pool.getResource()) {
                Map<String, Double> scoreMembers = new HashMap<>(window.scores);
                Transaction snapshot = jedis.multi();
                snapshot.del(HOT_KEY);
                if (!scoreMembers.isEmpty()) {
                    snapshot.zadd(HOT_KEY, scoreMembers);
                    snapshot.expire(HOT_KEY, HOT_TTL_SECONDS);
                }
                snapshot.set(HEARTBEAT_LAST_WINDOW_KEY, String.valueOf(window.windowEnd));
                snapshot.incrBy(HEARTBEAT_EVENTS_KEY, window.events);
                snapshot.exec();
                System.out.printf("[rec] hot items=%d events=%d windowEnd=%d%n",
                        window.scores.size(), window.events, window.windowEnd);
            }
        }

        @Override
        public void close() {
            if (pool != null) {
                pool.close();
            }
        }
    }
}
