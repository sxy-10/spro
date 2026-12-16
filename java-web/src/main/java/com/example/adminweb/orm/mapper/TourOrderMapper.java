package com.example.adminweb.orm.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.example.adminweb.orm.dto.DailyCount;
import com.example.adminweb.orm.dto.StatusCount;
import com.example.adminweb.orm.entity.TourOrder;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/**
 * 订单统计。只读，状态流转仍由 Node / Quartz 负责。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractMethodOrInterfaceMethodMustUseJavadocRule")
public interface TourOrderMapper extends BaseMapper<TourOrder> {

    /** 各状态笔数 */
    @Select("SELECT status, COUNT(*) AS cnt FROM tour_order GROUP BY status")
    List<StatusCount> countByStatus();

    /** 普通单 vs 秒杀单占比 */
    @Select("SELECT order_source AS status, COUNT(*) AS cnt FROM tour_order GROUP BY order_source")
    List<StatusCount> countBySource();

    /** 近 N 天下单量与金额趋势 */
    @Select("""
            SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day,
                   COUNT(*) AS cnt,
                   COALESCE(SUM(total_amount), 0) AS amount
            FROM tour_order
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL #{days} DAY)
            GROUP BY day
            ORDER BY day
            """)
    List<DailyCount> dailyTrend(@Param("days") int days);

    /** 已达成交易额（含已确认与完成，不含退款） */
    @Select("""
            SELECT COALESCE(SUM(total_amount), 0) FROM tour_order
            WHERE status IN ('PAID', 'CONFIRMED', 'COMPLETED')
            """)
    BigDecimal sumPaidAmount();

    /** 运营查询只读取该订单的联系方式。 */
    @Select("SELECT id, contact_phone FROM tour_order WHERE id = #{id}")
    TourOrder selectContact(@Param("id") long id);

    /** 最近订单，带产品标题（逻辑外键 product_id → travel_product.id） */
    @Select("""
            SELECT o.id, o.order_no, o.status, o.total_amount, o.order_source, o.created_at,
                   p.title AS product_title
            FROM tour_order o
            LEFT JOIN travel_product p ON p.id = o.product_id
            ORDER BY o.id DESC
            LIMIT #{limit}
            """)
    List<Map<String, Object>> selectRecent(@Param("limit") int limit);
}
