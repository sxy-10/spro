package com.example.adminweb.file;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 文件存储配置。切换环境只改 app.file.storage 与对应根路径即可。
 *
 * @author admin-web
 */
@Data
@Component
@ConfigurationProperties(prefix = "app.file")
public class FileStorageProperties {

    /** local / oss，对应 {@link StorageType} */
    private String storage = "local";

    /** 本地存储根目录，默认落在用户目录，避免写进 jar 所在目录 */
    private String localRoot = System.getProperty("user.home") + "/travel-agent-uploads";

    /** 单文件上限（MB） */
    private long maxSizeMb = 10L;

    /** 允许的扩展名白名单（小写，不含点） */
    private List<String> allowedExtensions = List.of("pdf", "png", "jpg", "jpeg", "zip");

    /** 对外访问前缀，与 Controller 的映射保持一致 */
    private String publicBaseUrl = "/api/files";

    /** 对象存储桶（storage=oss 时必填） */
    private String bucket = "";

    /** 对象存储地域节点（storage=oss 时必填） */
    private String endpoint = "";
}
