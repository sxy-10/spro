package com.example.adminweb;

import com.ulisesbocchio.jasyptspringboot.annotation.EnableEncryptableProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * B 端（旅行社）+ 平台方后台服务。
 *
 * <p>形态：Spring Boot 3.3 + REST 控制器（BFF）+ 同源托管的 React SPA。
 * 浏览器只持 {@code JSESSIONID} 与 {@code XSRF-TOKEN}，任何 token / HMAC 密钥都止于本进程。
 *
 * <p>棒3：{@code @EnableEncryptableProperties} 开启 Jasypt 配置解密，
 * application.yml 里 {@code ENC(...)} 形式的密文（数据库口令、内部接口密钥）在注入前被还原。
 */
@SpringBootApplication
@EnableEncryptableProperties
public class AdminWebApplication {

    public static void main(String[] args) {
        SpringApplication.run(AdminWebApplication.class, args);
    }
}
