package com.example.adminweb.file.validate;

import com.example.adminweb.file.FileStorageProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 第一环：大小与空文件。
 *
 * @author admin-web
 */
@Component
@RequiredArgsConstructor
public class SizeLimitValidator extends UploadValidator {

    private final FileStorageProperties properties;

    @Override
    protected void doValidate(UploadContext context) {
        if (context.getSize() <= 0) {
            throw new UploadRejectedException("文件为空");
        }
        long limitBytes = properties.getMaxSizeMb() * 1024L * 1024L;
        if (context.getSize() > limitBytes) {
            throw new UploadRejectedException("文件超过 " + properties.getMaxSizeMb() + "MB 上限");
        }
    }
}
