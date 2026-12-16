package com.example.adminweb.file.web;

import com.example.adminweb.file.FileStorageFactory;
import com.example.adminweb.file.StoredFile;
import com.example.adminweb.file.validate.UploadContext;
import com.example.adminweb.file.validate.UploadValidationChain;
import com.example.adminweb.web.ApiResult;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;

/**
 * 文件上传与下载。上传走"责任链校验 → 工厂选存储"两步，Controller 本身不含业务判断。
 *
 * @author admin-web
 */
@RestController
@RequestMapping("/api/files")
@RequiredArgsConstructor
public class FileUploadController {

    /** 嗅探需要读取的头长度 */
    private static final int HEADER_LENGTH = 8;

    private final UploadValidationChain uploadValidationChain;

    private final FileStorageFactory fileStorageFactory;

    /**
     * 上传文件。
     *
     * @param file 表单文件
     * @return 存储键与访问地址
     * @throws IOException 读取上传流失败
     */
    @PostMapping("/upload")
    public ApiResult<StoredFile> upload(@RequestParam("file") MultipartFile file) throws IOException {
        String originalName = file.getOriginalFilename();
        UploadContext context = new UploadContext();
        context.setOriginalName(originalName);
        context.setSize(file.getSize());
        context.setDeclaredContentType(file.getContentType());
        context.setExtension(extensionOf(originalName));
        try (InputStream probe = file.getInputStream()) {
            context.setHeader(probe.readNBytes(HEADER_LENGTH));
        }

        uploadValidationChain.validate(context);

        try (InputStream content = file.getInputStream()) {
            StoredFile stored = fileStorageFactory.active()
                    .store(content, originalName, file.getSize(), context.getEffectiveContentType());
            return ApiResult.ok(stored);
        }
    }

    /**
     * 下载文件。
     *
     * @param key 存储键
     * @return 文件字节流
     */
    @GetMapping("/download")
    public ResponseEntity<byte[]> download(@RequestParam("key") String key) {
        byte[] bytes = fileStorageFactory.active().read(key);
        String filename = key.substring(key.lastIndexOf('/') + 1);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .body(bytes);
    }

    /**
     * 取小写扩展名。
     *
     * @param name 原始文件名
     * @return 扩展名，无则空串
     */
    private String extensionOf(String name) {
        if (name == null) {
            return "";
        }
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) {
            return "";
        }
        return name.substring(dot + 1).toLowerCase();
    }
}
