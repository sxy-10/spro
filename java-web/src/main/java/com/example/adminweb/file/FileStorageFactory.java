package com.example.adminweb.file;

import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * 存储选择工厂。
 *
 * <p>**工厂模式**：业务层只说"我要存文件"，由本类按当前生效的配置给出具体实现。
 * 新增一种介质（比如 MinIO）只需写一个新的 {@link FileStorage} 实现，
 * 工厂不改一行 —— 依赖 Spring 的集合注入把实现自动登记进来，符合开闭原则。
 *
 * @author admin-web
 */
@Slf4j
@Component
public class FileStorageFactory {

    /** 介质 → 实现 */
    private final Map<StorageType, FileStorage> registry = new EnumMap<>(StorageType.class);

    /** 当前生效实现 */
    private final FileStorage active;

    public FileStorageFactory(List<FileStorage> storages, FileStorageProperties properties) {
        for (FileStorage storage : storages) {
            registry.put(storage.type(), storage);
        }
        StorageType want = parse(properties.getStorage());
        FileStorage chosen = registry.get(want);
        if (chosen == null) {
            // 配错了不能静默降级：宁可启动失败，也不要生产上悄悄写本地盘
            throw new IllegalStateException("未找到存储实现: " + properties.getStorage()
                    + "，可用=" + registry.keySet());
        }
        this.active = chosen;
        log.info("文件存储生效: {} -> {}", want, chosen.getClass().getSimpleName());
    }

    /**
     * 取当前生效的存储实现。
     *
     * @return 存储实现
     */
    public FileStorage active() {
        return active;
    }

    /**
     * 按类型取实现（测试或运维排查用）。
     *
     * @param type 介质类型
     * @return 实现，未注册时为 null
     */
    public FileStorage get(StorageType type) {
        return registry.get(type);
    }

    /**
     * 配置字符串转枚举，大小写不敏感。
     *
     * @param raw 配置值
     * @return 介质类型
     */
    private StorageType parse(String raw) {
        try {
            return StorageType.valueOf(raw.trim().toUpperCase());
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new IllegalStateException("非法的 app.file.storage 取值: " + raw, e);
        }
    }
}
