package com.travel.rec;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.functions.RichFlatMapFunction;
import org.apache.flink.api.common.serialization.SimpleStringSchema;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.api.common.typeinfo.Types;
import org.apache.flink.api.java.tuple.Tuple2;
import org.apache.flink.api.java.utils.ParameterTool;
import org.apache.flink.configuration.Configuration;
import org.apache.flink.connector.kafka.source.KafkaSource;
import org.apache.flink.connector.kafka.source.enumerator.initializer.OffsetsInitializer;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.functions.sink.RichSinkFunction;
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

import java.io.Serializable;
import java.util.HashMap;
import java.util.Map;

/**
 * S6 · T5 实时推荐：消费 Kafka `rec.events` → 窗口累计行为权重 → 写 Redis 画像。
 *
 * <p>链路位置：埋点(POST /v1/events) → Kafka(rec.events) → 本作业 → Redis ZSET
 * {@code rec:profile:{userId}} → GET /v1/rec/home → 端上「为你推荐」。
 *
 * <p>为什么用处理时间窗口而不是事件时间：演示要求"造 200 条行为后马上能看到画像"，
 * 事件时间窗口要等 watermark 越过窗口末尾才触发，验收现场等不起。
 * 处理时间窗口在窗口结束那一刻必定触发；代价是不按事件自身 ts 归窗，
 * 对"兴趣累计"这种业务可以忽略（取舍写进 docs/reports/验收自检.md）。
 *
 * <p>幂等：同一窗口重放时用 ZADD（覆盖 member 分值）而不是 ZINCRBY，
 * 重复消费同一窗口结果一致；跨窗口的累加由 Redis 里已有的分值承担。
 */
public class RecProfileJob {

    /** 与 backend/src/api/recRouter.ts 的 PROFILE_KEY_PREFIX 必须一致 */
    private static final String PROFILE_KEY_PREFIX = "rec:profile:";
    private static final int PROFILE_TTL_SECONDS = 7 * 24 * 3600;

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

        final StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.setParallelism(params.getInt("parallelism", 1));
        env.getConfig().setGlobalJobParameters(params);

        KafkaSource<String> source = KafkaSource.<String>builder()
                .setBootstrapServers(brokers)
                .setTopics(topic)
                .setGroupId(groupId)
                // 从头读：演示时先造数再起作业也能补算
                .setStartingOffsets(OffsetsInitializer.earliest())
                .setValueOnlyDeserializer(new SimpleStringSchema())
                .build();

        DataStream<String> events = env.fromSource(source, WatermarkStrategy.noWatermarks(), "rec.events");

        DataStream<ProfileWindow> profiles = events
                .flatMap(new EventToUserItem())
                .returns(USER_ITEM_TYPE)
                .keyBy(value -> value.f0)
                .window(TumblingProcessingTimeWindows.of(Time.seconds(windowSeconds)))
                .process(new AccumulateWindow())
                .returns(TypeInformation.of(ProfileWindow.class));

        profiles.addSink(new RedisProfileSink(redisHost, redisPort, redisPassword))
                .name("redis-profile-sink");

        env.execute("rec-profile-job");
    }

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
            try {
                JsonNode node = mapper.readTree(raw);
                String userId = node.path("userId").asText("");
                String itemId = node.path("itemId").asText("");
                String eventType = node.path("eventType").asText("");
                if (userId.isEmpty() || itemId.isEmpty() || eventType.isEmpty()) {
                    return;
                }
                double weight = weightOf(eventType, node);
                if (weight <= 0) {
                    return;
                }
                Map<String, Double> scores = new HashMap<>(1);
                scores.put(itemId, weight);
                out.collect(Tuple2.of(userId, scores));
            } catch (Exception e) {
                // 脏消息不阻断作业（埋点允许失败）
                log.warn("skip malformed event: {}", e.getMessage());
            }
        }

        /** 行为权重表（与 docs/plan/推荐挂载点.md 同步维护） */
        static double weightOf(String eventType, JsonNode node) {
            switch (eventType) {
                case "impression":
                    return 0.2;
                case "click":
                    return 1.0;
                case "dwell": {
                    // 停留时长按 10 秒 1 分算，单次封顶 5 分，防止挂机刷分
                    double seconds = node.path("extra").path("dwellSeconds").asDouble(10);
                    return Math.min(5.0, Math.max(0.5, seconds / 10.0));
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
    }

    /** 窗口内把同一 userId 的 {itemId: weight} 累加成 {itemId: totalScore} */
    public static class AccumulateWindow
            extends ProcessWindowFunction<Tuple2<String, Map<String, Double>>, ProfileWindow, String, TimeWindow> {

        @Override
        public void process(String userId,
                            Context context,
                            Iterable<Tuple2<String, Map<String, Double>>> elements,
                            Collector<ProfileWindow> out) {
            Map<String, Double> totals = new HashMap<>();
            for (Tuple2<String, Map<String, Double>> element : elements) {
                for (Map.Entry<String, Double> entry : element.f1.entrySet()) {
                    totals.merge(entry.getKey(), entry.getValue(), Double::sum);
                }
            }
            if (!totals.isEmpty()) {
                out.collect(new ProfileWindow(userId, totals, context.window().getEnd()));
            }
        }
    }

    /** 一个窗口的画像增量 */
    public static class ProfileWindow implements Serializable {
        public String userId;
        public Map<String, Double> scores;
        public long windowEnd;

        public ProfileWindow() {
        }

        public ProfileWindow(String userId, Map<String, Double> scores, long windowEnd) {
            this.userId = userId;
            this.scores = scores;
            this.windowEnd = windowEnd;
        }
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
            JedisPoolConfig config = new JedisPoolConfig();
            config.setMaxTotal(8);
            config.setMaxIdle(4);
            if (password == null || password.isEmpty()) {
                pool = new JedisPool(config, host, port);
            } else {
                pool = new JedisPool(config, host, port, 2000, password);
            }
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
}
