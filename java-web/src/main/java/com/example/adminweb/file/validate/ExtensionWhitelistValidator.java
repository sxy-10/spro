package com.example.adminweb.file.validate;

import com.example.adminweb.file.FileStorageProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 第二环：扩展名白名单。只做"声明层"筛选，真实类型由下一环的头字节校验兜底。
 *
 * @author admin-web
 */
@Component
@RequiredArgsConstructor
public class ExtensionWhitelistValidator extends UploadValidator {

    private final FileStorageProperties properties;

    @Override
    protected void doValidate(UploadContext context) {
        String ext = context.getExtension();
        if (ext == null || ext.isBlank()) {
            throw new UploadRejectedException("文件缺少扩展名");
        }
        List<String> allowed = properties.getAllowedExtensions();
        if (allowed == null || !allowed.contains(ext)) {
            throw new UploadRejectedException("不允许的扩展名: " + ext + "，允许: " + allowed);
        }
    }
}
