package com.example.adminweb.aspect;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * 棒3 · 声明式权限校验注解（由 {@link PermissionAspect} 在方法执行前拦截）。
 *
 * <p>Node 侧仍是权限判定的主入口；BFF 这层切面是纵深防御：
 * 即使某个 Java 转发接口漏配了 Node 权限码，也不会被无权限的会话调用到。
 *
 * <p>判定规则：会话里登录时缓存的 {@code /v1/users/me/permissions} 的
 * menus/buttons code 集合包含该权限码；{@code SUPER_ADMIN} 角色直接放行。
 */
@Documented
@Target({ElementType.TYPE, ElementType.METHOD})
@Retention(RetentionPolicy.RUNTIME)
public @interface RequirePermission {

    /** 权限码，如 order:manage:query */
    String value();
}