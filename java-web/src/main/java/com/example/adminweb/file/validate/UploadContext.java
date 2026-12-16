package com.example.adminweb.file.validate;

import com.example.adminweb.file.magic.DetectedType;
import lombok.Data;

/**
 * 上传校验上下文。责任链上每一环都往里补一项结论（扩展名 → 头字节 → 嗅探结果），
 * 最后一环拿到的是完整判断依据。
 *
 * @author admin-web
 */
@Data
public class UploadContext {

    /** 客户端提供的原始文件名 */
    private String originalName;

    /** 字节数 */
    private long size;

    /** 客户端声明的 Content-Type，仅作参考，不可信 */
    private String declaredContentType;

    /** 从文件名取到的扩展名（小写） */
    private String extension;

    /** 文件头字节 */
    private byte[] header;

    /** 魔数嗅探结果 */
    private DetectedType detected;

    /** 最终写库/落盘使用的 MIME，以嗅探结果为准 */
    private String effectiveContentType;
}
