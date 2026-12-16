package com.example.adminweb.aspect;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Arrays;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.aspectj.lang.annotation.Pointcut;
import org.aspectj.lang.reflect.MethodSignature;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.annotation.Order;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import static net.logstash.logback.argument.StructuredArguments.kv;

/**
 * 棒3 · 操作日志切面：所有 @RestController 的控制器方法统一记录
 * 「谁、什么请求、耗时多久、成功还是失败、错误是什么」。
 *
 * <p>输出到固定 logger 名 {@code AOP_AUDIT}：logback-spring.xml 为它单独准备了
 * logs/aop-audit.json.log（同时仍写进全量 JSON 日志，供 ELK 检索）。
 *
 * <p>安全约定：只记录类名/方法名/HTTP 方法/路径/耗时/结果，**不记录请求体与响应体**
 * （登录密码、token、用户资料都不进日志）。异常信息只保留异常类与 message 前 200 字。
 */
@Aspect
@Component
@Order(1)
public class OperationLogAspect {

    private static final Logger AUDIT = LoggerFactory.getLogger("AOP_AUDIT");
    private static final int MAX_ERROR_LENGTH = 200;

    /** 只拦截本项目控制器（含子包）中的 @RestController / @Controller 公有方法 */
    @Pointcut("within(com.example.adminweb..*) && @within(org.springframework.web.bind.annotation.RestController)")
    public void controllerMethods() {
    }

    @Around("controllerMethods()")
    public Object logOperation(ProceedingJoinPoint joinPoint) throws Throwable {
        long startedAt = System.nanoTime();
        MethodSignature signature = (MethodSignature) joinPoint.getSignature();
        String controller = signature.getDeclaringType().getSimpleName();
        String method = signature.getMethod().getName();
        HttpServletRequest request = currentRequest();
        String httpMethod = request == null ? "" : request.getMethod();
        String path = request == null ? "" : request.getRequestURI();
        String clientIp = clientIp(request);
        String actor = currentActor();
        String traceId = MDC.get("traceId");
        Object[] args = joinPoint.getArgs();

        try {
            Object result = joinPoint.proceed();
            long durationMs = (System.nanoTime() - startedAt) / 1_000_000;
            AUDIT.info("AOP操作审计 {} {} {} {} {} {} {} {} {} {} {} {} {}",
                    kv("event", "aop.operation"),
                    kv("controller", controller),
                    kv("method", method),
                    kv("httpMethod", httpMethod),
                    kv("path", path),
                    kv("actor", actor),
                    kv("clientIp", clientIp),
                    kv("traceId", traceId == null ? "" : traceId),
                    kv("durationMs", durationMs),
                    kv("result", "SUCCESS"),
                    kv("argCount", args == null ? 0 : args.length),
                    kv("argTypes", argTypes(args)),
                    kv("returnType", signature.getReturnType().getSimpleName()));
            return result;
        } catch (Throwable error) {
            long durationMs = (System.nanoTime() - startedAt) / 1_000_000;
            String message = error.getMessage() == null ? "" : error.getMessage();
            if (message.length() > MAX_ERROR_LENGTH) {
                message = message.substring(0, MAX_ERROR_LENGTH) + "…";
            }
            AUDIT.warn("AOP操作审计失败 {} {} {} {} {} {} {} {} {} {} {} {}",
                    kv("event", "aop.operation"),
                    kv("controller", controller),
                    kv("method", method),
                    kv("httpMethod", httpMethod),
                    kv("path", path),
                    kv("actor", actor),
                    kv("clientIp", clientIp),
                    kv("traceId", traceId == null ? "" : traceId),
                    kv("durationMs", durationMs),
                    kv("result", "FAILURE"),
                    kv("errorType", error.getClass().getSimpleName()),
                    kv("error", message));
            throw error;
        }
    }

    private static HttpServletRequest currentRequest() {
        ServletRequestAttributes attributes = (ServletRequestAttributes) RequestContextHolder.getRequestAttributes();
        return attributes == null ? null : attributes.getRequest();
    }

    private static String clientIp(HttpServletRequest request) {
        if (request == null) {
            return "";
        }
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        return request.getRemoteAddr() == null ? "" : request.getRemoteAddr();
    }

    private static String currentActor() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication == null || !authentication.isAuthenticated()
                || "anonymousUser".equals(authentication.getPrincipal())) {
            return "anonymous";
        }
        return authentication.getName();
    }

    /** 只记录参数类型，不记录值：防止密码/验证码/token 等敏感入参落日志 */
    private static String argTypes(Object[] args) {
        if (args == null || args.length == 0) {
            return "";
        }
        return Arrays.stream(args)
                .map(arg -> arg == null ? "null" : arg.getClass().getSimpleName())
                .reduce((left, right) -> left + "," + right)
                .orElse("");
    }
}