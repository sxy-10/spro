package com.example.adminweb.file.validate;

import com.example.adminweb.file.magic.DetectedType;
import com.example.adminweb.file.magic.MagicNumberDetector;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 第三环：魔数核对。扩展名与真实头字节不一致即拒绝，这是防"改后缀绕过白名单"的关键一环。
 *
 * <p>同时把校正后的 MIME 写回上下文，后续落盘与展示都用这个值，
 * 不再信任客户端声明的 Content-Type。
 *
 * @author admin-web
 */
@Component
@RequiredArgsConstructor
public class MagicNumberCheckValidator extends UploadValidator {

    private final MagicNumberDetector detector;

    @Override
    protected void doValidate(UploadContext context) {
        DetectedType detected = detector.detect(context.getHeader());
        context.setDetected(detected);
        if (detected == DetectedType.UNKNOWN) {
            throw new UploadRejectedException("无法识别的文件类型，已拒绝");
        }
        if (!matchesExtension(detected, context.getExtension())) {
            throw new UploadRejectedException(
                    "扩展名与文件真实类型不符：声明 ." + context.getExtension()
                            + "，实为 " + detected.getMimeType());
        }
        context.setEffectiveContentType(detected.getMimeType());
    }

    /**
     * 判断嗅探结果与声明扩展名是否兼容。
     *
     * @param detected 嗅探类型
     * @param ext      声明扩展名
     * @return 是否兼容
     */
    private boolean matchesExtension(DetectedType detected, String ext) {
        if (ext == null) {
            return false;
        }
        return switch (detected) {
            case JPEG -> "jpg".equals(ext) || "jpeg".equals(ext);
            case PNG -> "png".equals(ext);
            case PDF -> "pdf".equals(ext);
            case GIF -> "gif".equals(ext);
            case ZIP -> "zip".equals(ext) || "docx".equals(ext) || "xlsx".equals(ext);
            default -> false;
        };
    }
}
