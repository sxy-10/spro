package com.example.adminweb.file;

import com.example.adminweb.file.magic.MagicNumberDetector;
import com.example.adminweb.file.validate.ExtensionWhitelistValidator;
import com.example.adminweb.file.validate.MagicNumberCheckValidator;
import com.example.adminweb.file.validate.SizeLimitValidator;
import com.example.adminweb.file.validate.UploadContext;
import com.example.adminweb.file.validate.UploadRejectedException;
import com.example.adminweb.file.validate.UploadValidationChain;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 上传校验链单测。重点证明"改后缀骗不过魔数嗅探"。
 *
 * @author admin-web
 */
class UploadValidationTest {

    private static final byte[] PNG_HEADER = {(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};

    private static final byte[] PDF_HEADER = {0x25, 0x50, 0x44, 0x46, 0x2D};

    /**
     * 构造一条 1MB 上限的校验链。
     *
     * @return 校验链
     */
    private UploadValidationChain chain() {
        FileStorageProperties properties = new FileStorageProperties();
        properties.setMaxSizeMb(1L);
        SizeLimitValidator size = new SizeLimitValidator(properties);
        ExtensionWhitelistValidator ext = new ExtensionWhitelistValidator(properties);
        MagicNumberCheckValidator magic = new MagicNumberCheckValidator(new MagicNumberDetector());
        return new UploadValidationChain(size, ext, magic);
    }

    @Test
    @DisplayName("真 PNG：头字节与扩展名一致，放行并校正 MIME")
    void realPngShouldPass() {
        UploadContext ctx = new UploadContext();
        ctx.setOriginalName("cover.png");
        ctx.setExtension("png");
        ctx.setSize(1024);
        ctx.setHeader(PNG_HEADER);
        assertDoesNotThrow(() -> chain().validate(ctx));
        assertEquals("image/png", ctx.getEffectiveContentType());
    }

    @Test
    @DisplayName("假 PNG：改成 .png 但内容是 PDF，必须拒绝")
    void pdfRenamedToPngShouldBeRejected() {
        UploadContext ctx = new UploadContext();
        ctx.setOriginalName("malware.png");
        ctx.setExtension("png");
        ctx.setSize(1024);
        ctx.setHeader(PDF_HEADER);
        UploadRejectedException ex = assertThrows(UploadRejectedException.class,
                () -> chain().validate(ctx));
        assertTrue(ex.getMessage().contains("扩展名与文件真实类型不符"));
    }

    @Test
    @DisplayName("超出大小上限：在第一环就被拦下")
    void oversizeShouldBeRejectedEarly() {
        UploadContext ctx = new UploadContext();
        ctx.setOriginalName("big.png");
        ctx.setExtension("png");
        ctx.setSize(2L * 1024 * 1024);
        ctx.setHeader(PNG_HEADER);
        UploadRejectedException ex = assertThrows(UploadRejectedException.class,
                () -> chain().validate(ctx));
        assertTrue(ex.getMessage().contains("上限"));
    }

    @Test
    @DisplayName("扩展名不在白名单：第二环拒绝")
    void disallowedExtensionShouldBeRejected() {
        UploadContext ctx = new UploadContext();
        ctx.setOriginalName("run.exe");
        ctx.setExtension("exe");
        ctx.setSize(1024);
        ctx.setHeader(new byte[]{0x4D, 0x5A, 0x00, 0x00});
        UploadRejectedException ex = assertThrows(UploadRejectedException.class,
                () -> chain().validate(ctx));
        assertTrue(ex.getMessage().contains("不允许的扩展名"));
    }
}
