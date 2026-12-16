package com.example.adminweb.file.validate;

/**
 * 上传被拒绝。做成受检异常之外的独立类型，便于全局异常处理器统一映射成 400。
 *
 * @author admin-web
 */
public class UploadRejectedException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public UploadRejectedException(String message) {
        super(message);
    }
}
