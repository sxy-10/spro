package com.example.adminweb.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.quartz.JobDataMap;
import org.quartz.JobExecutionContext;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.core.io.ClassPathResource;
import org.springframework.web.client.RestClient;
import org.springframework.test.util.ReflectionTestUtils;

class TimerJobTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String[] TASKS = {
            InternalApiClient.TASK_EXPIRE_ORDERS,
            InternalApiClient.TASK_REFRESH_STOCK,
            InternalApiClient.TASK_SECKILL_TOGGLE,
            InternalApiClient.TASK_DASHBOARD_PREAGG
    };

    @Test
    void 四个任务可独立触发并记录成功状态() {
        StubInternalApiClient internal = new StubInternalApiClient(properties(null));
        TimerStatusRegistry status = new TimerStatusRegistry();
        TimerJob job = createJob(internal, status, properties(null));

        for (String task : TASKS) {
            job.execute(context(task));
        }

        assertThat(status.snapshot()).containsOnlyKeys(TASKS);
        assertThat(status.snapshot().values())
                .allSatisfy(run -> {
                    assertThat(run.ok()).isTrue();
                    assertThat(run.durationMs()).isGreaterThanOrEqualTo(0);
                    assertThat(run.startedAt()).isNotBlank();
                });
        assertThat(internal.calls).containsOnlyKeys(TASKS);
    }

    @Test
    void 注入单任务失败不影响其余三个任务() {
        StubInternalApiClient internal = new StubInternalApiClient(properties(null));
        TimerStatusRegistry status = new TimerStatusRegistry();
        TimerJob job = createJob(internal, status, properties(InternalApiClient.TASK_REFRESH_STOCK));

        for (String task : TASKS) {
            job.execute(context(task));
        }

        Map<String, TimerStatusRegistry.Run> runs = status.snapshot();
        assertThat(runs).hasSize(4);
        assertThat(runs.get(InternalApiClient.TASK_REFRESH_STOCK).ok()).isFalse();
        assertThat(runs.get(InternalApiClient.TASK_REFRESH_STOCK).message())
                .contains(InternalApiClient.TASK_REFRESH_STOCK);
        assertThat(runs.entrySet().stream()
                .filter(entry -> !entry.getKey().equals(InternalApiClient.TASK_REFRESH_STOCK))
                .map(Map.Entry::getValue))
                .allSatisfy(run -> assertThat(run.ok()).isTrue());
        assertThat(internal.calls).doesNotContainKey(InternalApiClient.TASK_REFRESH_STOCK);
        assertThat(internal.calls).hasSize(3);
    }

    @Test
    void 默认Quartz周期与S4验收口径一致() {
        InternalProperties properties = properties(null);
        YamlPropertiesFactoryBean yaml = new YamlPropertiesFactoryBean();
        yaml.setResources(new ClassPathResource("application.yml"));
        Properties config = yaml.getObject();

        assertThat(properties.cronFor(InternalApiClient.TASK_EXPIRE_ORDERS))
                .isEqualTo("0 */10 * * * ?");
        assertThat(properties.cronFor(InternalApiClient.TASK_REFRESH_STOCK))
                .isEqualTo("0 */5 * * * ?");
        assertThat(properties.cronFor(InternalApiClient.TASK_SECKILL_TOGGLE))
                .isEqualTo("0 0 * * * ?");
        assertThat(properties.cronFor(InternalApiClient.TASK_DASHBOARD_PREAGG))
                .isEqualTo("0 */5 * * * ?");
        assertThat(config).isNotNull();
        assertThat(config.getProperty("app.internal.timers.expire-orders"))
                .isEqualTo(properties.cronFor(InternalApiClient.TASK_EXPIRE_ORDERS));
        assertThat(config.getProperty("app.internal.timers.refresh-stock"))
                .isEqualTo(properties.cronFor(InternalApiClient.TASK_REFRESH_STOCK));
        assertThat(config.getProperty("app.internal.timers.seckill-toggle"))
                .isEqualTo(properties.cronFor(InternalApiClient.TASK_SECKILL_TOGGLE));
        assertThat(config.getProperty("app.internal.timers.dashboard-preagg"))
                .isEqualTo(properties.cronFor(InternalApiClient.TASK_DASHBOARD_PREAGG));
    }

    private static TimerJob createJob(InternalApiClient internal, TimerStatusRegistry status,
                                      InternalProperties properties) {
        TimerJob job = new TimerJob();
        ReflectionTestUtils.setField(job, "internal", internal);
        ReflectionTestUtils.setField(job, "status", status);
        ReflectionTestUtils.setField(job, "properties", properties);
        return job;
    }

    private static InternalProperties properties(String failTask) {
        return new InternalProperties("http://localhost", "test-secret", true, Map.of(), failTask);
    }

    private static JobExecutionContext context(String task) {
        JobDataMap dataMap = new JobDataMap(Map.of(TimerJob.TASK_KEY, task));
        return (JobExecutionContext) Proxy.newProxyInstance(
                TimerJobTest.class.getClassLoader(),
                new Class<?>[]{JobExecutionContext.class},
                (proxy, method, arguments) -> method.getName().equals("getMergedJobDataMap") ? dataMap : null);
    }

    private static final class StubInternalApiClient extends InternalApiClient {
        private final Map<String, Integer> calls = new HashMap<>();

        private StubInternalApiClient(InternalProperties properties) {
            super(RestClient.create(), properties, new InternalSigner());
        }

        @Override
        public JsonNode runTimer(String task) {
            calls.merge(task, 1, Integer::sum);
            return JSON.createObjectNode().put("task", task);
        }
    }
}
