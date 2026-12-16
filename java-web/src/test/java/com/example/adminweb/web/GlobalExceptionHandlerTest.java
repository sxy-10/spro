package com.example.adminweb.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.example.adminweb.api.NodeApiException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.server.ResponseStatusException;

class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    @Test
    void 未处理异常的响应不泄露堆栈或SQL() {
        var response = handler.handleUnexpected(
                new IllegalStateException("SELECT password FROM sys_user at com.example.SecretDao"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo(50000);
        assertThat(response.getBody().message()).isEqualTo("服务器内部错误，请稍后重试");
        assertThat(response.getBody().toString()).doesNotContain("SELECT", "sys_user", "SecretDao");
    }

    @Test
    void 服务端状态异常不透传reason() {
        var response = handler.handleStatus(new ResponseStatusException(
                HttpStatus.INTERNAL_SERVER_ERROR, "SQL syntax error: SELECT * FROM private_table"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().message()).isEqualTo("服务器内部错误，请稍后重试");
        assertThat(response.getBody().toString()).doesNotContain("SQL syntax", "private_table");
    }

    @Test
    void Node服务端错误不透传业务异常内容() {
        var response = handler.handleNode(
                new NodeApiException(500, 50000, "SQL syntax error: SELECT * FROM private_table", "trace-1"),
                new MockHttpServletRequest());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_GATEWAY);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo(50200);
        assertThat(response.getBody().toString()).doesNotContain("SQL syntax", "private_table");
    }
}
