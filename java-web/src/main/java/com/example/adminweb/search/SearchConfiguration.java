package com.example.adminweb.search;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

/**
 * S3 / T3-d —— 搜索模块 Spring 装配。
 *
 * <p>{@code @EnableScheduling} 放在这个局部配置类上而不是主类上，
 * 避免影响 S4 的 Quartz 定时器体系（两套调度并存会互相干扰）。
 */
@Configuration
@EnableConfigurationProperties(SearchProperties.class)
@EnableScheduling
public class SearchConfiguration {

    private final SearchRateLimiter limiter;

    public SearchConfiguration(SearchRateLimiter limiter) {
        this.limiter = limiter;
    }

    /** 每分钟清理过期的限流桶，避免长时间运行后 Map 无限增长 */
    @Scheduled(fixedDelayString = "60000")
    public void evictRateLimitWindows() {
        limiter.evictExpired();
    }
}
