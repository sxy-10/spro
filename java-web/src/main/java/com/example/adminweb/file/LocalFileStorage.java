package com.example.adminweb.file;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.UUID;

/**
 * 本地磁盘存储。开发机与单机演示用。
 *
 * <p>键结构为 {@code yyyyMM/uuid.ext}：按月分桶避免单目录堆到几十万文件，
 * 文件名用 UUID 而不是原始名，既防同名覆盖也防原始名里的路径穿越字符。
 *
 * @author admin-web
 */
@Slf4j
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "app.file.storage", havingValue = "local", matchIfMissing = true)
public class LocalFileStorage implements FileStorage {

    private static final DateTimeFormatter MONTH_FORMAT = DateTimeFormatter.ofPattern("yyyyMM");

    private final FileStorageProperties properties;

    @Override
    public StoredFile store(InputStream input, String originalName, long size, String contentType) {
        String ext = extensionOf(originalName);
        String month = LocalDate.now().format(MONTH_FORMAT);
        String key = month + "/" + UUID.randomUUID().toString().replace("-", "") + "." + ext;
        Path target = resolveInsideRoot(key);
        try {
            Files.createDirectories(target.getParent());
            Files.copy(input, target, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new IllegalStateException("写入本地文件失败: " + key, e);
        }
        String url = properties.getPublicBaseUrl() + "/" + key;
        return new StoredFile(key, url, size, contentType);
    }

    @Override
    public byte[] read(String key) {
        Path target = resolveInsideRoot(key);
        try {
            return Files.readAllBytes(target);
        } catch (IOException e) {
            throw new IllegalStateException("读取本地文件失败: " + key, e);
        }
    }

    @Override
    public boolean delete(String key) {
        Path target = resolveInsideRoot(key);
        try {
            return Files.deleteIfExists(target);
        } catch (IOException e) {
            log.warn("删除本地文件失败: {}", key, e);
            return false;
        }
    }

    @Override
    public StorageType type() {
        return StorageType.LOCAL;
    }

    /**
     * 把键解析成根目录下的绝对路径，并强制校验未越出根目录。
     * 这是防路径穿越（{@code ../../etc/passwd}）的关键一步，不能省。
     *
     * @param key 存储键
     * @return 绝对路径
     */
    private Path resolveInsideRoot(String key) {
        Path root = Paths.get(properties.getLocalRoot()).toAbsolutePath().normalize();
        Path target = root.resolve(key).normalize();
        if (!target.startsWith(root)) {
            throw new IllegalArgumentException("非法的存储键: " + key);
        }
        return target;
    }

    /**
     * 取小写扩展名，无扩展名时给 bin。
     *
     * @param name 原始文件名
     * @return 扩展名
     */
    private String extensionOf(String name) {
        if (name == null) {
            return "bin";
        }
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) {
            return "bin";
        }
        return name.substring(dot + 1).toLowerCase();
    }
}
