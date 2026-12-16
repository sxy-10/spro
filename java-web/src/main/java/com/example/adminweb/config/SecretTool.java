package com.example.adminweb.config;

import java.io.InputStream;
import org.jasypt.encryption.StringEncryptor;
import org.jasypt.encryption.pbe.PooledPBEStringEncryptor;
import org.jasypt.encryption.pbe.config.SimpleStringPBEConfig;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.ClassPathResource;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import java.io.IOException;
import java.util.List;

/**
 * 棒3 · 配置敏感信息加密的使用说明与命令行工具。
 *
 * <p>application.yml 里所有 {@code ENC(...)} 都可用这个类生成/校验：
 * <pre>
 *   # 生成一个新密文（比如给新环境换数据库口令）
 *   java -cp target/classes;... com.example.adminweb.config.SecretTool encrypt "new-secret"
 *   # 用启动时的环境变量口令解密验证
 *   java ... com.example.adminweb.config.SecretTool decrypt "ENC(...)"
 *   # 生成一个 48 字节随机串（做 JWT_SECRET / INTERNAL_API_SECRET）
 *   java ... com.example.adminweb.config.SecretTool generate
 * </pre>
 *
 * <p>算法与 application.yml 的 {@code jasypt.encryptor.*} 保持一致：
 * PBEWITHHMACSHA512ANDAES_256 + 随机 16 字节 IV + 随机盐 + Base64 输出。
 * 口令优先取环境变量 {@code JASYPT_ENCRYPTOR_PASSWORD}。
 */
public final class SecretTool {

    private static final String DEFAULT_DEV_PASSWORD = "spro-dev-jasypt-key-2026";
    private static final String ALGORITHM = "PBEWITHHMACSHA512ANDAES_256";

    private SecretTool() {
    }

    public static StringEncryptor createEncryptor(String password) {
        SimpleStringPBEConfig config = new SimpleStringPBEConfig();
        config.setPassword(password);
        config.setAlgorithm(ALGORITHM);
        config.setKeyObtentionIterations("1000");
        config.setPoolSize("1");
        config.setSaltGeneratorClassName("org.jasypt.salt.RandomSaltGenerator");
        config.setIvGeneratorClassName("org.jasypt.iv.RandomIvGenerator");
        config.setStringOutputType("base64");
        PooledPBEStringEncryptor encryptor = new PooledPBEStringEncryptor();
        encryptor.setConfig(config);
        return encryptor;
    }

    public static String encrypt(String plaintext, String password) {
        return createEncryptor(password).encrypt(plaintext);
    }

    public static String decrypt(String ciphertext, String password) {
        return createEncryptor(password).decrypt(ciphertext);
    }

    public static String masterPassword() {
        String fromEnv = System.getenv("JASYPT_ENCRYPTOR_PASSWORD");
        return (fromEnv == null || fromEnv.isBlank()) ? DEFAULT_DEV_PASSWORD : fromEnv;
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 0) {
            System.out.println("用法：SecretTool encrypt <明文> | decrypt <密文或ENC(...)> | generate | check");
            return;
        }
        String command = args[0];
        String password = masterPassword();
        switch (command) {
            case "encrypt" -> {
                require(args, 2, "encrypt 需要明文参数");
                String encrypted = encrypt(args[1], password);
                System.out.println("ENC(" + encrypted + ")");
            }
            case "decrypt" -> {
                require(args, 2, "decrypt 需要密文参数");
                String value = args[1];
                if (value.startsWith("ENC(") && value.endsWith(")")) {
                    value = value.substring(4, value.length() - 1);
                }
                System.out.println(decrypt(value, password));
            }
            case "generate" -> {
                byte[] bytes = new byte[48];
                new java.security.SecureRandom().nextBytes(bytes);
                StringBuilder builder = new StringBuilder();
                for (byte value : bytes) {
                    builder.append(String.format("%02x", value));
                }
                System.out.println(builder);
            }
            case "check" -> checkApplicationYml(password);
            default -> System.out.println("未知命令：" + command);
        }
    }

    private static void require(String[] args, int minLength, String message) {
        if (args.length < minLength) {
            throw new IllegalArgumentException(message);
        }
    }

    /** 自检：解密 classpath:application.yml 里的全部 ENC(...) 并打印（不回显明文，只看能否解开） */
    private static void checkApplicationYml(String password) throws IOException {
        YamlPropertySourceLoader loader = new YamlPropertySourceLoader();
        List<PropertySource<?>> sources = loader.load("application.yml", new ClassPathResource("application.yml"));
        StringEncryptor encryptor = createEncryptor(password);
        java.util.regex.Pattern pattern = java.util.regex.Pattern.compile("ENC\\(([A-Za-z0-9+/=]+)\\)");
        int found = 0;
        for (PropertySource<?> source : sources) {
            StandardEnvironment environment = new StandardEnvironment();
            environment.getPropertySources().addFirst(source);
            for (String name : ((org.springframework.core.env.EnumerablePropertySource<?>) source).getPropertyNames()) {
                String raw = String.valueOf(source.getProperty(name));
                java.util.regex.Matcher matcher = pattern.matcher(raw);
                while (matcher.find()) {
                    found += 1;
                    String plain = encryptor.decrypt(matcher.group(1));
                    System.out.println("[OK] " + name + " 解密成功（长度 " + plain.length() + "）");
                }
            }
        }
        System.out.println("共校验 " + found + " 个 ENC(...) 配置项");
    }
}