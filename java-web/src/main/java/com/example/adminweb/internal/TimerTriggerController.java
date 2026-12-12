package com.example.adminweb.internal;

import com.example.adminweb.web.ApiResult;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * 定时任务的手动触发与台账（演示/排障入口，浏览器可用，路径在 /api 下）。
 *
 * <p>与 Quartz 的关系：Quartz 是"按时自动跑"，这里是"当场手跑一次"，两者最终都调
 * {@link InternalApiClient#runTimer}，因此签名、幂等口径完全一致 —— 演示时不用等 cron。
 *
 * <p>注意命名：{@code /api/internal/timers} 是**给浏览器/演示用的 BFF 接口**，
 * 不是 Node 的 {@code /internal/timers}（那条路径公网 404，浏览器永远碰不到）。
 * 这里仍然要过会话认证，不额外开权限码：能登录后台的人本来就看得见定时任务台账。
 */
@RestController
@RequestMapping("/api/internal/timers")
public class TimerTriggerController {

    private static final Logger log = LoggerFactory.getLogger(TimerTriggerController.class);

    private static final Set<String> TASKS = Set.of(
            InternalApiClient.TASK_EXPIRE_ORDERS,
            InternalApiClient.TASK_REFRESH_STOCK,
            InternalApiClient.TASK_SECKILL_TOGGLE,
            InternalApiClient.TASK_DASHBOARD_PREAGG);

    private final InternalApiClient internal;
    private final TimerStatusRegistry status;
    private final InternalProperties properties;

    public TimerTriggerController(InternalApiClient internal, TimerStatusRegistry status,
                                  InternalProperties properties) {
        this.internal = internal;
        this.status = status;
        this.properties = properties;
    }

    /**
     * 手动跑一次；默认同一分钟内重复调用会拿到同一份结果（幂等）。
     *
     * <p>{@code ?force=1} 跳过这层复用、真正再执行一次：大屏走势图要求"每次触发都留一个快照点"，
     * 否则同一分钟内连点两次只有一个点。并发锁不受影响，仍由 Node 侧保证。
     */
    @PostMapping("/{task}")
    public ApiResult<JsonNode> run(@PathVariable String task,
                                   @RequestParam(name = "force", defaultValue = "false") boolean force) {
        if (!TASKS.contains(task)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "未定义的定时任务：" + task);
        }
        // 手动触发与 Quartz 共用同一份台账：验收判据是"触发一次后 GET 台账四项 ok=true"，
        // 如果这里不记，手动跑成功也看不到，且失败注入的演示口径会与定时轮次不一致。
        long startedAtMillis = System.currentTimeMillis();
        String startedAt = TimerStatusRegistry.nowIso();
        try {
            if (properties.failTask() != null && task.equals(properties.failTask().trim())) {
                throw new IllegalStateException("演示用故障注入：" + task + " 于 " + startedAt);
            }
            JsonNode result = internal.runTimer(task, force);
            long cost = System.currentTimeMillis() - startedAtMillis;
            String summary = result == null ? "{}" : result.toString();
            log.info("手动触发 成功 task={} force={} 耗时={}ms 结果={}", task, force, cost, summary);
            status.record(new TimerStatusRegistry.Run(task, startedAt, cost, true,
                    TimerStatusRegistry.abbreviate(summary)));
            return ApiResult.ok(result);
        } catch (RuntimeException error) {
            long cost = System.currentTimeMillis() - startedAtMillis;
            String reason = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
            log.warn("手动触发 失败 task={} force={} 耗时={}ms 原因={}", task, force, cost, reason);
            status.record(new TimerStatusRegistry.Run(task, startedAt, cost, false,
                    TimerStatusRegistry.abbreviate(reason)));
            throw error;
        }
    }

    /** 台账：每个任务最近一次的任务名 / 开始时间 / 耗时 / 是否成功 / 结果摘要。 */
    @GetMapping
    public ApiResult<Map<String, Object>> status() {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("timers_enabled", properties.timersEnabled());
        data.put("fail_task", properties.failTask() == null ? "" : properties.failTask());
        data.put("timers", status.snapshot());
        return ApiResult.ok(data);
    }
}
