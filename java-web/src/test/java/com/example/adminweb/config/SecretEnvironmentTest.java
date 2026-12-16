package com.example.adminweb.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;

/**
 * 棒3 · 配置敏感信息加密的 Spring 集成验证：
 * 启动上下文后，从 Environment 读到的值必须已经是解密后的明文，而不是 ENC(...) 字面量。
 * （测试环境不设置 TAS_DB_PASSWORD / INTERNAL_API_SECRET 环境变量时会走 yml 里的 ENC 默认值）
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.internal.timers-enabled=false"
})
class SecretEnvironmentTest {

    @Autowired
    private Environment environment;

    @Test
    void 应用上下文能解密yml中的ENC配置() {
        assertThat(environment.getProperty("jasypt.encryptor.algorithm"))
                .isEqualTo("PBEWITHHMACSHA512ANDAES_256");

        String internalSecret = environment.getProperty("app.internal.secret");
        // 若运行环境注入了覆盖变量则以其为准；否则验证 yml 里 ENC 默认值解密后的明文
        String expectedInternal = System.getenv("INTERNAL_API_SECRET");
        assertThat(internalSecret)
                .isNotBlank()
                .doesNotStartWith("ENC(")
                .isEqualTo(expectedInternal != null && !expectedInternal.isBlank()
                        ? expectedInternal
                        : "285bdc01a3099525e1526205c06e142161c02ad5a6a4db18a98480de4524d696");

        String expectedDb = System.getenv("TAS_DB_PASSWORD");
        String dbPassword = environment.getProperty("spring.datasource.password");
        assertThat(dbPassword)
                .isNotBlank()
                .doesNotStartWith("ENC(")
                .isEqualTo(expectedDb != null && !expectedDb.isBlank() ? expectedDb : "root123");
    }
}