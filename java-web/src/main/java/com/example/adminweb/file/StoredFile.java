package com.example.adminweb.file;

/**
 * 落盘结果。调用方只需要 key 与可访问 URL，不关心背后是磁盘还是对象存储。
 *
 * @param key          存储键（相对路径），删除与读取都用它
 * @param url          对外访问地址
 * @param size         字节数
 * @param contentType  实际 MIME（已按魔数校正，不是客户端声明值）
 * @author admin-web
 */
public record StoredFile(String key, String url, long size, String contentType) {
}
