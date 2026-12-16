package com.example.adminweb.orm;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

/**
 * ORM 接口的 HTTP 层验证：真实会话 + 真实 MySQL，走完整的 Controller 链路。
 *
 * <p>与 {@code OrmSmokeTest} 的分工：那个证明"Mapper 能连库出数"，本类证明
 * "这些数能通过 HTTP 出到浏览器"——路由是否注册、安全链是否覆盖、
 * Jackson 的 SNAKE_CASE 是否把 Map 键原样吐出来，只有打 URL 才验得到。
 *
 * <p>沿用 {@code AuthFlowTest} 的两个处理：
 * 1) MockMvc 不启真实 Tomcat，用 @MockBean 顶掉 WebSocket 容器 bean，
 *    否则 ServletContext 里没有 ServerContainer，整个上下文加载失败；
 * 2) 排除 SessionAutoConfiguration，把会话退回内存，免得依赖常驻 Redis。
 *
 * @author admin-web
 */
@SpringBootTest
@AutoConfigureMockMvc
class OrmEndpointTest {

    @MockBean
    private ServletServerContainerFactoryBean webSocketContainer;

    private static final HttpServer NODE;

    static {
        try {
            NODE = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            NODE.createContext("/", OrmEndpointTest::handle);
            NODE.start();
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        String base = "http://127.0.0.1:" + NODE.getAddress().getPort();
        registry.add("app.node.base-url", () -> base);
        registry.add("app.internal.base-url", () -> base);
        registry.add("app.internal.secret", () -> "test-internal-secret-with-more-than-32-characters");
        registry.add("app.internal.timers-enabled", () -> "false");
        registry.add("spring.autoconfigure.exclude",
                () -> "org.springframework.boot.autoconfigure.session.SessionAutoConfiguration");
    }

    @AfterAll
    static void stopNode() {
        NODE.stop(0);
    }

    /**
     * 登录链路的 Node 桩。本类只关心 ORM 接口，桩里只需要撑住登录与会话。
     *
     * @param exchange 请求
     * @throws IOException 写响应失败
     */
    private static void handle(HttpExchange exchange) throws IOException {
        String path = exchange.getRequestURI().getPath();
        String body = switch (path) {
            case "/v1/auth/captcha" ->
                    "{\"code\":0,\"message\":\"ok\",\"data\":{\"captcha_id\":\"cap-1\",\"captcha_image\":\"<svg/>\"}}";
            case "/v1/auth/login/account" ->
                    "{\"code\":0,\"message\":\"ok\",\"data\":{\"token\":\"node-token\",\"refresh_token\":\"refresh\","
                            + "\"expires_in\":1800,\"user_id\":\"7\"}}";
            case "/v1/users/me" ->
                    "{\"code\":0,\"message\":\"ok\",\"data\":{\"user_id\":\"7\",\"nickname\":\"演示管理员\","
                            + "\"roles\":[{\"role_id\":\"1\",\"name\":\"平台超管\",\"code\":\"SUPER_ADMIN\"}]}}";
            case "/v1/users/me/permissions" ->
                    "{\"code\":0,\"message\":\"ok\",\"data\":{\"menus\":[],\"buttons\":[]}}";
            default -> "{\"code\":40400,\"message\":\"未预期的桩路径 " + path + "\",\"data\":null}";
        };
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(body.startsWith("{\"code\":0") ? 200 : 400, bytes.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    @Autowired
    private MockMvc mockMvc;

    /**
     * 走真实登录接口建立会话。
     *
     * @return 已认证的会话
     * @throws Exception 请求失败
     */
    private MockHttpSession login() throws Exception {
        MvcResult result = mockMvc.perform(post("/api/auth/login")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Captcha-Id", "cap-1")
                        .content("{\"account\":\"admin\",\"password\":\"password\",\"captcha_code\":\"ab12\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andReturn();
        return (MockHttpSession) result.getRequest().getSession(false);
    }

    @Test
    void 未登录访问ORM接口返回401与20012() throws Exception {
        mockMvc.perform(get("/api/orm/overview"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(20012));
    }

    @Test
    void 登录后总览接口返回真实聚合数据() throws Exception {
        MockHttpSession session = login();

        mockMvc.perform(get("/api/orm/overview").session(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                // 键名必须是 snake_case：Jackson 的 SNAKE_CASE 策略对 Map 键不生效，
                // 所以这些键是在 Service 里显式写的，这里正是校验它没被改坏
                .andExpect(jsonPath("$.data.user_by_status").isArray())
                .andExpect(jsonPath("$.data.order_by_status").isArray())
                .andExpect(jsonPath("$.data.gmv").exists())
                .andExpect(jsonPath("$.data.recent_orders").isArray());
    }

    @Test
    void 审计分页接口接受参数并返回分页结构() throws Exception {
        MockHttpSession session = login();

        mockMvc.perform(get("/api/orm/audit/page?page=1&size=5").session(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.records").isArray())
                .andExpect(jsonPath("$.data.current").value(1))
                .andExpect(jsonPath("$.data.size").value(5));
    }

    @Test
    void 产品榜接口返回排行数组() throws Exception {
        MockHttpSession session = login();

        mockMvc.perform(get("/api/orm/products/top?n=3").session(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data").isArray());
    }
}
