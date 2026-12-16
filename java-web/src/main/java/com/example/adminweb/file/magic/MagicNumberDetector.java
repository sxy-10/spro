package com.example.adminweb.file.magic;

import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;

/**
 * 魔数嗅探：按文件头字节判定真实类型。
 *
 * <p>为什么不能信扩展名与 Content-Type：两者都由客户端提供，改个后缀就能把
 * 可执行体伪装成 .png 传进来。落盘前做一次头字节核对，是上传链路最廉价也最有效的一道闸。
 *
 * <p>实现上只读前 8 字节，不把整个文件载入内存，10MB 的图和 10KB 的图代价一致。
 *
 * @author admin-web
 */
@Component
public class MagicNumberDetector {

    /** 需要读取的最大头长度 */
    private static final int SNIFF_LENGTH = 8;

    /** 判定所需的最小头长度 */
    private static final int MIN_HEADER_LENGTH = 4;

    /** PDF 文件头：%PDF */
    private static final int[] MAGIC_PDF = {0x25, 0x50, 0x44, 0x46};

    /** PNG 文件头：89 50 4E 47 0D 0A 1A 0A */
    private static final int[] MAGIC_PNG = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};

    /** JPEG 文件头：FF D8 FF */
    private static final int[] MAGIC_JPEG = {0xFF, 0xD8, 0xFF};

    /** GIF 文件头：GIF8 */
    private static final int[] MAGIC_GIF = {0x47, 0x49, 0x46, 0x38};

    /** ZIP 文件头：PK 03 04（docx/xlsx 同族） */
    private static final int[] MAGIC_ZIP = {0x50, 0x4B, 0x03, 0x04};

    /**
     * 嗅探真实类型。
     *
     * @param header 文件头字节，至少前 4 字节，不足按无法识别处理
     * @return 判定结果，无法匹配返回 {@link DetectedType#UNKNOWN}
     */
    public DetectedType detect(byte[] header) {
        if (header == null || header.length < MIN_HEADER_LENGTH) {
            return DetectedType.UNKNOWN;
        }
        if (startsWith(header, MAGIC_PDF)) {
            return DetectedType.PDF;
        }
        if (startsWith(header, MAGIC_PNG)) {
            return DetectedType.PNG;
        }
        if (startsWith(header, MAGIC_JPEG)) {
            return DetectedType.JPEG;
        }
        if (startsWith(header, MAGIC_GIF)) {
            return DetectedType.GIF;
        }
        if (startsWith(header, MAGIC_ZIP)) {
            return DetectedType.ZIP;
        }
        return DetectedType.UNKNOWN;
    }

    /**
     * 从任意输入流读取头部并嗅探。
     *
     * @param input 输入流，方法内部不关闭
     * @return 判定结果
     * @throws IOException 读取失败
     */
    public DetectedType detect(InputStream input) throws IOException {
        byte[] buffer = new byte[SNIFF_LENGTH];
        int read = input.read(buffer);
        if (read <= 0) {
            return DetectedType.UNKNOWN;
        }
        byte[] actual = new byte[read];
        System.arraycopy(buffer, 0, actual, 0, read);
        return detect(actual);
    }

    /**
     * 逐字节比较前缀。
     *
     * @param data     实际数据
     * @param expected 期望的字节序列（以 int 表达，便于书写十六进制）
     * @return 是否完全匹配
     */
    private boolean startsWith(byte[] data, int[] expected) {
        if (data.length < expected.length) {
            return false;
        }
        for (int i = 0; i < expected.length; i++) {
            if ((data[i] & 0xFF) != expected[i]) {
                return false;
            }
        }
        return true;
    }
}
