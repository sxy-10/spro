package com.example.adminweb.file.magic;

import lombok.Getter;

/**
 * 文件真实类型。只认文件头字节，不认扩展名、不认 Content-Type。
 *
 * @author admin-web
 */
@Getter
public enum DetectedType {

    /** %PDF- */
    PDF("pdf", "application/pdf"),

    /** 89 50 4E 47 0D 0A 1A 0A */
    PNG("png", "image/png"),

    /** FF D8 FF */
    JPEG("jpg", "image/jpeg"),

    /** 47 49 46 38 */
    GIF("gif", "image/gif"),

    /** 50 4B 03 04（docx/xlsx/jar 也是它，容器层面无法再细分） */
    ZIP("zip", "application/zip"),

    /** 无法识别 */
    UNKNOWN("bin", "application/octet-stream");

    /** 归一化后的扩展名 */
    private final String extension;

    /** 对应 MIME */
    private final String mimeType;

    DetectedType(String extension, String mimeType) {
        this.extension = extension;
        this.mimeType = mimeType;
    }
}
