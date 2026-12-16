package com.example.adminweb.file;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.InputStream;

/**
 * 对象存储实现（生产用）。
 *
 * <p>当前为**显式占位**而不是悄悄退回本地：配置成 oss 却没接 SDK 时，
 * 直接抛异常让部署当场暴露，比"看似成功其实写到了容器临时盘、重启即丢"要安全得多。
 * 接入时在此实现内替换为 OSS SDK 的 putObject / getObject / deleteObject 三处调用即可，
 * 上层业务代码无需改动 —— 这正是策略模式的价值。
 *
 * @author admin-web
 */
@Slf4j
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "app.file.storage", havingValue = "oss")
public class OssFileStorage implements FileStorage {

    private final FileStorageProperties properties;

    @Override
    public StoredFile store(InputStream input, String originalName, long size, String contentType) {
        throw new UnsupportedOperationException(
                "对象存储尚未接入 SDK，请先实现 OssFileStorage，或把 app.file.storage 改回 local。"
                        + " bucket=" + properties.getBucket() + ", endpoint=" + properties.getEndpoint());
    }

    @Override
    public byte[] read(String key) {
        throw new UnsupportedOperationException("对象存储尚未接入 SDK");
    }

    @Override
    public boolean delete(String key) {
        throw new UnsupportedOperationException("对象存储尚未接入 SDK");
    }

    @Override
    public StorageType type() {
        return StorageType.OSS;
    }
}
