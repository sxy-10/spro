package com.example.adminweb.file.validate;

import org.springframework.stereotype.Component;

/**
 * 校验链装配。三环顺序不可调换：
 * <pre>大小 → 扩展名白名单 → 魔数核对</pre>
 * 先排除空文件与超大文件（最便宜），再筛声明层，最后才读字节做真实类型判断。
 * 顺序反过来会让攻击者用 10MB 的假扩展名文件逼你读盘。
 *
 * @author admin-web
 */
@Component
public class UploadValidationChain {

    private final UploadValidator head;

    public UploadValidationChain(SizeLimitValidator sizeLimitValidator,
                                 ExtensionWhitelistValidator extensionWhitelistValidator,
                                 MagicNumberCheckValidator magicNumberCheckValidator) {
        sizeLimitValidator.linkTo(extensionWhitelistValidator)
                .linkTo(magicNumberCheckValidator);
        this.head = sizeLimitValidator;
    }

    /**
     * 执行整条链。
     *
     * @param context 上传上下文
     * @throws UploadRejectedException 任一环拒绝
     */
    public void validate(UploadContext context) {
        head.validate(context);
    }
}
