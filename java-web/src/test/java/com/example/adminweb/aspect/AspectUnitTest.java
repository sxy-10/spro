package com.example.adminweb.aspect;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.example.adminweb.security.AdminUser;
import com.example.adminweb.security.SessionKeys;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.aop.aspectj.annotation.AspectJProxyFactory;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.server.ResponseStatusException;

/**
 * 棒3 · AOP 切面单测（不启动 Spring 容器，直接用 AspectJProxyFactory 织入两个切面）：
 *   1. @RequirePermission 有权限放行 / 无权限 403；
 *   2. 操作日志切面记录成功与失败事件（controller/method/path/durationMs/result）；
 *   3. 超管角色直接放行；
 *   4. 参数值（如密码）不进入审计日志。
 */
class AspectUnitTest {

    @RestController
    static class SampleController {

        @GetMapping("/api/sample/secure")
        @RequirePermission("order:manage:query")
        public String secure(String password) {
            return "ok:" + password;
        }

        @GetMapping("/api/sample/open")
        public String open() {
            return "open";
        }

        @GetMapping("/api/sample/fail")
        public String fail() {
            throw new IllegalStateException("下游失败了");
        }
    }

    private ListAppender<ILoggingEvent> auditAppender;
    private Logger auditLogger;

    @BeforeEach
    void setUp() {
        auditLogger = (Logger) LoggerFactory.getLogger("AOP_AUDIT");
        auditAppender = new ListAppender<>();
        auditAppender.start();
        auditLogger.addAppender(auditAppender);
        // 把切面按顺序织入样本控制器：OperationLog 外层（Order 1），Permission 内层（Order 2）
        AspectJProxyFactory factory = new AspectJProxyFactory(new SampleController());
        factory.setProxyTargetClass(true);
        factory.addAspect(new OperationLogAspect());
        factory.addAspect(new PermissionAspect(new ObjectMapper()));
        SampleController.class.getName();
        proxy = factory.getProxy();
    }

    private SampleController proxy;

    @AfterEach
    void tearDown() {
        auditLogger.detachAppender(auditAppender);
        SecurityContextHolder.clearContext();
        RequestContextHolder.resetRequestAttributes();
    }

    private static void bindRequest(String method, String uri, String permissionsJson) {
        MockHttpServletRequest request = new MockHttpServletRequest(method, uri);
        request.setRemoteAddr("127.0.0.1");
        if (permissionsJson != null) {
            MockHttpSession session = new MockHttpSession();
            session.setAttribute(SessionKeys.PERMISSIONS_JSON, permissionsJson);
            request.setSession(session);
        }
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
    }

    private static void login(String... roles) {
        AdminUser user = new AdminUser("7", "演示用户", List.of(roles));
        SecurityContextHolder.getContext().setAuthentication(
                UsernamePasswordAuthenticationToken.authenticated(user, null, user.getAuthorities()));
    }

    @Test
    void 有权限时放行且记录操作日志() {
        login("AGENCY_ADMIN");
        bindRequest("GET", "/api/sample/secure",
                "{\"menus\":[{\"code\":\"order:manage\"}],\"buttons\":[{\"code\":\"order:manage:query\"}]}");

        String result = proxy.secure("S3cret!");
        assertThat(result).isEqualTo("ok:S3cret!");

        assertThat(auditAppender.list).hasSize(1);
        String message = auditAppender.list.get(0).getFormattedMessage();
        assertThat(message).contains("event=aop.operation", "controller=SampleController", "method=secure",
                "result=SUCCESS", "path=/api/sample/secure");
        // 参数值（密码）不落日志，只记录参数类型
        assertThat(message).doesNotContain("S3cret!");
    }

    @Test
    void 无权限时返回403并记录拒绝日志() {
        login("AGENCY_ADMIN");
        bindRequest("GET", "/api/sample/secure", "{\"menus\":[],\"buttons\":[]}");

        assertThatThrownBy(() -> proxy.secure("x"))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(error -> {
                    ResponseStatusException statusError = (ResponseStatusException) error;
                    assertThat(statusError.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
                    assertThat(statusError.getReason()).contains("order:manage:query");
                });

        // 外层操作日志记录 FAILURE，内层权限切面记录 permission_denied
        assertThat(auditAppender.list).isNotEmpty();
        String allMessages = auditAppender.list.stream()
                .map(ILoggingEvent::getFormattedMessage)
                .reduce("", (left, right) -> left + "\n" + right);
        assertThat(allMessages).contains("aop.permission_denied", "requiredPermission=order:manage:query");
        assertThat(allMessages).contains("aop.operation", "result=FAILURE", "errorType=ResponseStatusException");
    }

    @Test
    void 超管角色无需按钮权限直接放行() {
        login("SUPER_ADMIN");
        bindRequest("GET", "/api/sample/secure", "{\"menus\":[],\"buttons\":[]}");
        assertThat(proxy.secure("x")).isEqualTo("ok:x");
    }

    @Test
    void 未标注权限的接口不被权限切面拦截但仍有操作日志() {
        login("AGENCY_ADMIN");
        bindRequest("GET", "/api/sample/open", "{\"menus\":[],\"buttons\":[]}");

        assertThat(proxy.open()).isEqualTo("open");
        assertThat(auditAppender.list).hasSize(1);
        assertThat(auditAppender.list.get(0).getFormattedMessage()).contains("method=open", "result=SUCCESS");
    }

    @Test
    void 业务异常时记录失败日志并保留耗时() {
        login("AGENCY_ADMIN");
        bindRequest("GET", "/api/sample/fail", "{\"menus\":[],\"buttons\":[]}");

        assertThatThrownBy(() -> proxy.fail())
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("下游失败了");
        assertThat(auditAppender.list).hasSize(1);
        String message = auditAppender.list.get(0).getFormattedMessage();
        assertThat(message).contains("result=FAILURE", "errorType=IllegalStateException", "下游失败了", "durationMs=");
    }
}