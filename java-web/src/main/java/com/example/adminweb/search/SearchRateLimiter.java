package com.example.adminweb.search;

import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * S3 / T3-d —— BFF 层搜索限流（滑动窗口计数）。
 *
 * <p>Node 侧已有一层 Redis 限流（{@code rateLimit('search:query:...')}），这里再加一层是为了：
 * <ol>
 *   <li>在 Node 短暂不可用时也能快速拒绝风暴请求，避免把线程都挂在 HTTP 等待上；</li>
 *   <li>演示"搜索服务集成 glue"里的限流能力，答辩时可在代码里定位到具体类。</li>
 * </ol>
 *
 * <p>实现取舍：单机演示用 ConcurrentHashMap + 分钟桶足够；多实例部署请关掉这层，
 * 只保留 Node 的 Redis 限流（否则每个实例各算各的，限流值被放大 N 倍）。
 */
@Component
public class SearchRateLimiter {

    private final Map<String, Window> windows = new ConcurrentHashMap<>();

    /** 是否允许本次请求 */
    public boolean allow(String userKey, int limitPerMinute) {
        long bucket = Instant.now().getEpochSecond() / 60;
        Window window = windows.compute(userKey, (key, existing) -> {
            if (existing == null || existing.bucket != bucket) return new Window(bucket, 1);
            existing.count.incrementAndGet();
            return existing;
        });
        return window.count.get() <= limitPerMinute;
    }

    /** 定时清理过期桶，防止 keys 无限增长（由 SearchConfiguration 的 @Scheduled 调用） */
    public void evictExpired() {
        long bucket = Instant.now().getEpochSecond() / 60;
        windows.entrySet().removeIf(entry -> entry.getValue().bucket < bucket - 1);
    }

    private static final class Window {
        private final long bucket;
        private final java.util.concurrent.atomic.AtomicInteger count;

        private Window(long bucket, int initial) {
            this.bucket = bucket;
            this.count = new java.util.concurrent.atomic.AtomicInteger(initial);
        }
    }
}
