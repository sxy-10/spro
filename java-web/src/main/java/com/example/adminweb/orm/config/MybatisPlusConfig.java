package com.example.adminweb.orm.config;

import com.baomidou.mybatisplus.annotation.DbType;
import com.baomidou.mybatisplus.extension.plugins.MybatisPlusInterceptor;
import com.baomidou.mybatisplus.extension.plugins.inner.BlockAttackInnerInterceptor;
import com.baomidou.mybatisplus.extension.plugins.inner.PaginationInnerInterceptor;
import org.mybatis.spring.annotation.MapperScan;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * MyBatis-Plus 装配。
 *
 * <p>棒2（持久层）引入 ORM 的三条明确理由：
 * <ol>
 *   <li>BFF 原本对每条聚合指标都要向 Node 发一次 HTTP，再让 Node 走 mysql2 拼 SQL；
 *       一次大屏刷新 = 6~10 个跨进程往返。ORM 直连后压成 1 次 SQL。</li>
 *   <li>统计口径需要复用于定时任务与导出，落在 Mapper 里才有单一实现。</li>
 *   <li>写操作依旧只走 Node，这里用 {@link BlockAttackInnerInterceptor} 直接封死
 *       全表 update/delete，从架构上保证"BFF 不会误改业务数据"。</li>
 * </ol>
 *
 * @author admin-web
 */
@Configuration
@MapperScan("com.example.adminweb.orm.mapper")
public class MybatisPlusConfig {

    /** 单页最大条数，防止前端传 pageSize=100000 把库打穿 */
    private static final long MAX_PAGE_SIZE = 500L;

    /**
     * ORM 拦截器链。
     *
     * @return 已装配分页与防全表更新拦截器的实例
     */
    @Bean
    public MybatisPlusInterceptor mybatisPlusInterceptor() {
        MybatisPlusInterceptor interceptor = new MybatisPlusInterceptor();
        // 分页：审计日志、用户列表都要翻页，交给框架生成 LIMIT 而不是手拼字符串
        PaginationInnerInterceptor pagination = new PaginationInnerInterceptor(DbType.MYSQL);
        pagination.setMaxLimit(MAX_PAGE_SIZE);
        // 页码越界返回空列表，不回到第一页，避免前端误以为看到了第一页数据
        pagination.setOverflow(false);
        interceptor.addInnerInterceptor(pagination);
        // 阻断全表更新/删除：BFF 侧只读，这条是架构护栏而不是风格偏好
        interceptor.addInnerInterceptor(new BlockAttackInnerInterceptor());
        return interceptor;
    }
}
