package com.example.adminweb.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * 棒3 · 配置敏感信息加密验证：
 * 1. application.yml 中不存在明文数据库口令 / 内部接口密钥；
 * 2. 所有 ENC(...) 都能用配置的算法 + 口令解出原始值；
 * 3. 同一明文两次加密结果不同（随机 IV / 盐，不是固定可猜的编码）。
 */
class SecretCryptoTest {

    private static final String MASTER_PASSWORD = "spro-dev-jasypt-key-2026";

    private static String readApplicationYml() throws Exception {
        try (InputStream in = new org.springframework.core.io.ClassPathResource("application.yml").getInputStream()) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    @Test
    void yml中敏感配置均为ENC密文且可被正确解密() throws Exception {
        String yml = readApplicationYml();

        // 明文绝迹
        assertThat(yml).doesNotContain("root123");
        assertThat(yml).doesNotContain("285bdc01a3099525e1526205c06e142161c02ad5a6a4db18a98480de4524d696");
        // 关键安全配置齐全
        assertThat(yml).contains("PBEWITHHMACSHA512ANDAES_256");
        assertThat(yml).contains("RandomIvGenerator");
        assertThat(yml).contains("JASYPT_ENCRYPTOR_PASSWORD");

        Matcher matcher = Pattern.compile("ENC\\(([A-Za-z0-9+/=]+)\\)").matcher(yml);
        java.util.List<String> ciphertexts = new java.util.ArrayList<>();
        while (matcher.find()) {
            ciphertexts.add(matcher.group(1));
        }
        assertThat(ciphertexts).hasSizeGreaterThanOrEqualTo(2);

        java.util.List<String> plaintexts = ciphertexts.stream()
                .map(cipher -> SecretTool.decrypt(cipher, MASTER_PASSWORD))
                .toList();
        assertThat(plaintexts).contains("root123");
        assertThat(plaintexts).contains("285bdc01a3099525e1526205c06e142161c02ad5a6a4db18a98480de4524d696");

        // 错了口令必须解不开（不能静默返回乱码）
        assertThat(org.junit.jupiter.api.Assertions.assertThrows(Exception.class,
                () -> SecretTool.decrypt(ciphertexts.get(0), "wrong-password"))).isNotNull();
    }

    @Test
    void 同一明文两次加密结果不同且都能还原() {
        String first = SecretTool.encrypt("hello-secret", MASTER_PASSWORD);
        String second = SecretTool.encrypt("hello-secret", MASTER_PASSWORD);
        assertThat(first).isNotEqualTo(second);
        assertThat(SecretTool.decrypt(first, MASTER_PASSWORD)).isEqualTo("hello-secret");
        assertThat(SecretTool.decrypt(second, MASTER_PASSWORD)).isEqualTo("hello-secret");
    }
}