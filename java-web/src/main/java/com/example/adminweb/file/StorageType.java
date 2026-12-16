package com.example.adminweb.file;

/**
 * 存储介质类型。开发机落本地磁盘，生产走对象存储，靠配置切换而不是改代码。
 *
 * @author admin-web
 */
public enum StorageType {

    /** 本机磁盘，仅开发与单机演示 */
    LOCAL,

    /** 对象存储（OSS/S3 兼容），生产用 */
    OSS
}
