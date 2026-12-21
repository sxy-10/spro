package com.travel.rec;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.flink.api.java.tuple.Tuple2;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * S5 · Flink 作业单元测试。
 *
 * <p>只测不依赖 Flink 运行期的纯函数（权重表 / 窗口累加 / TopN / 埋点解析），
 * 因此 `mvn -f flink/pom.xml test` 不需要起 JobManager、Kafka、Redis，能在 CI 里跑。
 * 窗口触发与 Redis 写入属于集成行为，由 deploy/flink-up.ps1 + scripts/gen-events.ts 实测。
 */
class RecProfileJobTest {

    /* ---------------------------- 权重表 ---------------------------- */

    @Test
    @DisplayName("权重表：七类事件与任务卡一致")
    void weightTableMatchesContract() {
        assertEquals(0.2, RecProfileJob.weightOf("impression"), 1e-9);
        assertEquals(1.0, RecProfileJob.weightOf("click"), 1e-9);
        assertEquals(2.0, RecProfileJob.weightOf("share"), 1e-9);
        assertEquals(3.0, RecProfileJob.weightOf("like"), 1e-9);
        assertEquals(4.0, RecProfileJob.weightOf("favorite"), 1e-9);
        assertEquals(5.0, RecProfileJob.weightOf("order"), 1e-9);
        assertEquals(0.0, RecProfileJob.weightOf("unknown"), 1e-9);
        assertEquals(0.0, RecProfileJob.weightOf(null), 1e-9);
    }

    @Test
    @DisplayName("dwell 权重：10 秒 1 分，下限 0.5、上限 5，防挂机刷分")
    void dwellWeightIsClamped() {
        assertEquals(1.0, RecProfileJob.weightOf("dwell", 10), 1e-9);
        assertEquals(0.5, RecProfileJob.weightOf("dwell", 1), 1e-9);
        assertEquals(0.5, RecProfileJob.weightOf("dwell", 0), 1e-9);
        assertEquals(5.0, RecProfileJob.weightOf("dwell", 60), 1e-9);
        assertEquals(5.0, RecProfileJob.weightOf("dwell", 99999), 1e-9);
    }

    /* --------------------------- 窗口累加 --------------------------- */

    @Test
    @DisplayName("窗口累加：同一 itemId 多次行为求和，不同 itemId 各自保留")
    void accumulateSumsSameItem() {
        List<Map<String, Double>> batches = new ArrayList<>();
        batches.add(itemScore("10", 1.0));
        batches.add(itemScore("10", 0.2));
        batches.add(itemScore("11", 3.0));

        Map<String, Double> totals = RecProfileJob.accumulate(batches);

        assertEquals(1.2, totals.get("10"), 1e-9);
        assertEquals(3.0, totals.get("11"), 1e-9);
        assertEquals(2, totals.size());
    }

    @Test
    @DisplayName("窗口累加：空输入返回空 Map，不抛异常")
    void accumulateEmptyIsSafe() {
        assertTrue(RecProfileJob.accumulate(new ArrayList<>()).isEmpty());
    }

    /* ---------------------------- TopN ----------------------------- */

    @Test
    @DisplayName("TopN：60 条截断到 50 条，按分值倒序")
    void topNTruncatesAndSorts() {
        Map<String, Double> scores = new HashMap<>();
        for (int i = 0; i < 60; i++) {
            scores.put("item" + i, (double) i);
        }

        Map<String, Double> top = RecProfileJob.topN(scores, 50);

        assertEquals(50, top.size());
        Iterator<Map.Entry<String, Double>> iterator = top.entrySet().iterator();
        Map.Entry<String, Double> first = iterator.next();
        assertEquals("item59", first.getKey());
        assertEquals(59.0, first.getValue(), 1e-9);
        assertTrue(top.containsKey("item10"));
        assertTrue(!top.containsKey("item9"));
    }

    @Test
    @DisplayName("TopN：分值相同按 itemId 升序，结果可复现")
    void topNBreaksTiesByItemId() {
        Map<String, Double> scores = new HashMap<>();
        scores.put("b", 2.0);
        scores.put("a", 2.0);
        scores.put("c", 2.0);

        List<String> order = new ArrayList<>(RecProfileJob.topN(scores, 2).keySet());

        assertEquals(List.of("a", "b"), order);
    }

    /* -------------------------- 埋点解析 --------------------------- */

    @Test
    @DisplayName("埋点解析：合法事件产出 (userId, {itemId: weight})")
    void parseEventProducesProfileDelta() {
        String raw = "{\"userId\":\"7\",\"itemType\":\"PRODUCT\",\"itemId\":\"45\","
                + "\"eventType\":\"click\",\"ts\":\"2026-12-13T10:00:00.000Z\",\"sessionId\":\"s1\"}";

        Tuple2<String, Map<String, Double>> parsed = RecProfileJob.parseEvent(raw, new ObjectMapper());

        assertNotNull(parsed);
        assertEquals("7", parsed.f0);
        assertEquals(1.0, parsed.f1.get("45"), 1e-9);
    }

    @Test
    @DisplayName("埋点解析：缺 userId / 未知事件 / 非 JSON 一律丢弃，不抛异常")
    void parseEventDropsMalformed() {
        ObjectMapper mapper = new ObjectMapper();
        assertNull(RecProfileJob.parseEvent("{\"itemId\":\"45\",\"eventType\":\"click\"}", mapper));
        assertNull(RecProfileJob.parseEvent("{\"userId\":\"7\",\"itemId\":\"45\",\"eventType\":\"view\"}", mapper));
        assertNull(RecProfileJob.parseEvent("not-json", mapper));
    }

    @Test
    @DisplayName("热门榜解析：同一条埋点产出 (itemId, weight)，与画像分支口径一致")
    void parseItemWeightMatchesProfileBranch() {
        String raw = "{\"userId\":\"7\",\"itemType\":\"travel_product\",\"itemId\":\"45\",\"eventType\":\"favorite\","
                + "\"ts\":\"2026-12-13T10:00:00.000Z\",\"sessionId\":\"s1\"}";

        Tuple2<String, Double> parsed = RecProfileJob.parseItemWeight(raw, new ObjectMapper());

        assertNotNull(parsed);
        assertEquals("45", parsed.f0);
        assertEquals(4.0, parsed.f1, 1e-9);
        assertNull(RecProfileJob.parseItemWeight("{\"eventType\":\"click\"}", new ObjectMapper()));
    }

    @Test
    void pointOfInterestNeverContributesToRouteRanking() {
        String poi = "{\"userId\":\"7\",\"itemType\":\"POI\",\"itemId\":\"45\",\"eventType\":\"favorite\"}";
        ObjectMapper mapper = new ObjectMapper();
        assertNull(RecProfileJob.parseEvent(poi, mapper));
        assertNull(RecProfileJob.parseItemWeight(poi, mapper));
    }

    private static Map<String, Double> itemScore(String itemId, double score) {
        Map<String, Double> map = new HashMap<>();
        map.put(itemId, score);
        return map;
    }
}
