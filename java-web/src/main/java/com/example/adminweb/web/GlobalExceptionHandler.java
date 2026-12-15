package com.example.adminweb.web;

import com.example.adminweb.api.NodeApiException;
import com.example.adminweb.api.NodeUnavailableException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * 异常出口：保证任何错误都以统一包络返回，前端只写一套解析逻辑。
 *
 * <p>三档语义要分清，否则前端会把"服务挂了"当成"没登录"：
 * <ul>
 *   <li>Node 业务错误：原样透传 Node 的 code/message（10001 参数错误、20012 未登录、20013 越权）；</li>
 *   <li>Node 不可达/超时：503 + 50300，页面提示"服务暂不可用"，可以重试；</li>
 *   <li>Java 自己的 4xx：按 HTTP 状态映射成同一套 code。</li>
 * </ul>
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiResult<Void>> handleNotFound(NoResourceFoundException ex) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ApiResult.error(40400, "接口或资源不存在：" + ex.getResourcePath()));
    }

    /**
     * 缺少必填查询参数 / 参数类型不对 / 请求体不是合法 JSON —— 都是调用方问题，必须是 400。
     *
     * <p>不单独接这三类异常时，它们会落到下面的兜底分支变成 500「服务器内部错误」，
     * 前端和排查的人都会以为是服务挂了。P 端日志中心（/api/platform/logs 必填 type）就踩过这条。
     */
    @ExceptionHandler({
            MissingServletRequestParameterException.class,
            MethodArgumentTypeMismatchException.class,
            HttpMessageNotReadableException.class
    })
    public ResponseEntity<ApiResult<Void>> handleBadRequest(Exception ex) {
        String message;
        if (ex instanceof MissingServletRequestParameterException missing) {
            message = "缺少必填参数：" + missing.getParameterName();
        } else if (ex instanceof MethodArgumentTypeMismatchException mismatch) {
            message = "参数格式不正确：" + mismatch.getName();
        } else {
            message = "请求体不是合法的 JSON";
        }
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ApiResult.error(10001, message));
    }

    @ExceptionHandler(NodeApiException.class)
    public ResponseEntity<ApiResult<Void>> handleNode(NodeApiException ex, HttpServletRequest request) {
        if (ex.httpStatus() >= 500) {
            log.warn("Node 服务端错误 http_status={} code={} trace_id={}",
                    ex.httpStatus(), ex.code(), ex.traceId());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                    .body(ApiResult.error(50200, "后端服务暂不可用，请稍后重试"));
        }
        if (ex.isUnauthorized()) {
            // Node 说 token 失效：本地会话必须一起销毁，否则页面会"看起来还登录着"
            HttpSession session = request.getSession(false);
            if (session != null) {
                session.invalidate();
            }
        }
        HttpStatus status;
        if (ex.isUnauthorized()) {
            status = HttpStatus.UNAUTHORIZED;
        } else if (ex.isForbidden()) {
            status = HttpStatus.FORBIDDEN;
        } else {
            HttpStatus resolved = HttpStatus.resolve(ex.httpStatus());
            status = (resolved != null && ex.httpStatus() >= 400 && ex.httpStatus() < 500)
                    ? resolved
                    : HttpStatus.BAD_GATEWAY;
        }
        int code = ex.code() != 0 ? ex.code() : 50000;
        String traceId = ex.traceId() != null && !ex.traceId().isBlank() ? ex.traceId() : TraceId.current();
        return ResponseEntity.status(status).body(new ApiResult<>(code, ex.getMessage(), null, traceId));
    }

    @ExceptionHandler(NodeUnavailableException.class)
    public ResponseEntity<ApiResult<Void>> handleNodeUnavailable(NodeUnavailableException ex) {
        log.warn("Node 不可用 trace_id={} message={} cause={}", TraceId.current(), ex.getMessage(),
                ex.getCause() == null ? "无" : ex.getCause().getClass().getSimpleName() + ": " + ex.getCause().getMessage());
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(ApiResult.error(50300, "后端服务暂不可用，请稍后重试"));
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<ApiResult<Void>> handleStatus(ResponseStatusException ex) {
        HttpStatus status = HttpStatus.resolve(ex.getStatusCode().value());
        if (status == null) {
            status = HttpStatus.INTERNAL_SERVER_ERROR;
        }
        if (status.is5xxServerError()) {
            log.error("服务端错误 trace_id={}", TraceId.current(), ex);
            return ResponseEntity.status(status)
                    .body(ApiResult.error(50000, "服务器内部错误，请稍后重试"));
        }
        int code = switch (status) {
            case BAD_REQUEST -> 10001;
            case UNAUTHORIZED -> 20012;
            case FORBIDDEN -> 20013;
            case NOT_FOUND -> 40400;
            case TOO_MANY_REQUESTS -> 20014;
            default -> 10001;
        };
        String message = ex.getReason() != null ? ex.getReason() : status.getReasonPhrase();
        return ResponseEntity.status(status).body(ApiResult.error(code, message));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiResult<Void>> handleUnexpected(Exception ex) {
        log.error("未处理服务异常 trace_id={}", TraceId.current(), ex);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(ApiResult.error(50000, "服务器内部错误，请稍后重试"));
    }

}
