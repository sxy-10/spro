package com.example.adminweb.file;

import java.io.InputStream;

/**
 * 文件存储策略。多环境适配的落点：同一套上传代码，开发机写磁盘、生产写对象存储，
 * 差异只体现在本接口的实现类上，业务层零改动。
 *
 * <p>这是一条典型的**策略模式**：{@code FileStorage} 是策略接口，
 * {@link LocalFileStorage} 与 {@link OssFileStorage} 是具体策略，
 * 由 {@code FileStorageFactory} 按配置选择，Spring 只注入当前环境那一个。
 *
 * @author admin-web
 */
public interface FileStorage {

    /**
     * 保存文件。
     *
     * @param input        文件流
     * @param originalName 原始文件名（仅用于取扩展名）
     * @param size         字节数
     * @param contentType  已校正的 MIME
     * @return 落盘结果
     */
    StoredFile store(InputStream input, String originalName, long size, String contentType);

    /**
     * 读取文件内容。
     *
     * @param key 存储键
     * @return 文件字节
     */
    byte[] read(String key);

    /**
     * 删除文件。
     *
     * @param key 存储键
     * @return 是否删除成功
     */
    boolean delete(String key);

    /**
     * 当前实现对应的介质类型。
     *
     * @return 介质类型
     */
    StorageType type();
}
