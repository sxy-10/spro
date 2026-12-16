package com.example.adminweb.aspect;

import com.example.adminweb.security.AdminUser;
import com.example.adminweb.security.SessionKeys;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import java.util.HashSet;
import java.util.Set;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.aspectj.lang.reflect.MethodSignature;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.server.ResponseStatusException;

import static net.logstash.logback.argument.StructuredArguments.kv;

/**
 * 棒3 · 权限切面：拦截标注了 {@link RequirePermission} 的控制器方法/类。
 *
 * <p>权限码来源：登录时写入 HttpSession 的 menus/buttons（与前端菜单隐藏同一份数据）。
 * 这里不信任前端，直接读服务端会话；超管角色 SUPER_ADMIN 放行。
 * 拒绝时记录 AOP_AUDIT 审计日志并抛 403（由 GlobalExceptionHandler 统一映射 code=20013）。
 */
@Aspect
@Component
@Order(2)
public class PermissionAspect {

    private static final Logger AUDIT = LoggerFactory.getLogger("AOP_AUDIT");
    private static final Logger log = LoggerFactory.getLogger(PermissionAspect.class);

    private final ObjectMapper objectMapper;

    public PermissionAspect(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Around("@annotation(com.example.adminweb.aspect.RequirePermission) || @within(com.example.adminweb.aspect.RequirePermission)")
    public Object checkPermission(ProceedingJoinPoint joinPoint) throws Throwable {
        MethodSignature signature = (MethodSignature) joinPoint.getSignature();
        RequirePermission annotation = AnnotatedElementUtils.findMergedAnnotation(signature.getMethod(), RequirePermission.class);
        if (annotation == null) {
            annotation = AnnotatedElementUtils.findMergedAnnotation(joinPoint.getTarget().getClass(), RequirePermission.class);
        }
        if (annotation == null || annotation.value().isBlank()) {
            return joinPoint.proceed();
        }
        String required = annotation.value().trim();

        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication == null || !authentication.isAuthenticated()) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "未登录或会话已过期");
        }
        if (isSuperAdmin(authentication) || hasPermission(authentication, required)) {
            return joinPoint.proceed();
        }

        String path = currentRequestPath();
        String user = authentication.getName();
        AUDIT.warn("AOP权限拒绝 {} {} {} {}",
                kv("event", "aop.permission_denied"),
                kv("user", user),
                kv("requiredPermission", required),
                kv("path", path));
        throw new ResponseStatusException(HttpStatus.FORBIDDEN, "缺少操作权限：" + required);
    }

    private static String currentRequestPath() {
        ServletRequestAttributes attributes = (ServletRequestAttributes) RequestContextHolder.getRequestAttributes();
        if (attributes == null) {
            return "";
        }
        HttpServletRequest request = attributes.getRequest();
        return request.getMethod() + " " + request.getRequestURI();
    }

    private static boolean isSuperAdmin(Authentication authentication) {
        Object principal = authentication.getPrincipal();
        if (principal instanceof AdminUser adminUser) {
            return adminUser.roles() != null && adminUser.roles().contains("SUPER_ADMIN");
        }
        return authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_SUPER_ADMIN".equals(authority.getAuthority()));
    }

    /** 从会话缓存的 permissions JSON 中收集 menus/buttons code */
    private boolean hasPermission(Authentication authentication, String required) {
        if (authentication.getAuthorities().stream()
                .anyMatch(authority -> authority.getAuthority().equals("PERM:" + required))) {
            return true;
        }
        ServletRequestAttributes attributes = (ServletRequestAttributes) RequestContextHolder.getRequestAttributes();
        if (attributes == null) {
            return false;
        }
        HttpServletRequest request = attributes.getRequest();
        HttpSession session = request.getSession(false);
        if (session == null) {
            return false;
        }
        Object raw = session.getAttribute(SessionKeys.PERMISSIONS_JSON);
        if (!(raw instanceof String permissionsJson) || permissionsJson.isBlank()) {
            return false;
        }
        try {
            Set<String> codes = new HashSet<>();
            JsonNode root = objectMapper.readTree(permissionsJson);
            collectCodes(root.path("menus"), codes);
            collectCodes(root.path("buttons"), codes);
            return codes.contains(required);
        } catch (Exception parseError) {
            // 权限缓存损坏时按无权限处理（fail-closed），不要放行
            log.warn("会话中的 permissions JSON 解析失败，按无权限处理：{}", parseError.getMessage());
            return false;
        }
    }

    private static void collectCodes(JsonNode nodes, Set<String> codes) {
        if (nodes == null || !nodes.isArray()) {
            return;
        }
        for (JsonNode node : nodes) {
            String code = node.path("code").asText("");
            if (!code.isBlank()) {
                codes.add(code);
            }
            collectCodes(node.path("children"), codes);
        }
    }
}