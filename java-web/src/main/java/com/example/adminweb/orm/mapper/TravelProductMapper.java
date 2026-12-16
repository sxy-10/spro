package com.example.adminweb.orm.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.example.adminweb.orm.dto.ProductRank;
import com.example.adminweb.orm.dto.StatusCount;
import com.example.adminweb.orm.entity.TravelProduct;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * 产品查询。平台端审核队列与转化率排行。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractMethodOrInterfaceMethodMustUseJavadocRule")
public interface TravelProductMapper extends BaseMapper<TravelProduct> {

    /** 下单量 Top N（仅上架且有效） */
    @Select("""
            SELECT id, title, order_count AS orderCount, conversion_rate AS conversionRate
            FROM travel_product
            WHERE is_active = 1
            ORDER BY order_count DESC, id
            LIMIT #{n}
            """)
    List<ProductRank> topByOrderCount(@Param("n") int n);

    /** 按审核状态分组，平台端审核看板用 */
    @Select("SELECT audit_status AS status, COUNT(*) AS cnt FROM travel_product GROUP BY audit_status")
    List<StatusCount> countByAuditStatus();

    /** 待审核队列 */
    @Select("""
            SELECT * FROM travel_product
            WHERE audit_status = 'PENDING'
            ORDER BY updated_at DESC
            LIMIT #{limit}
            """)
    List<TravelProduct> selectPendingAudit(@Param("limit") int limit);
}
