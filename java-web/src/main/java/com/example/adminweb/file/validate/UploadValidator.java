package com.example.adminweb.file.validate;

/**
 * 上传校验节点。两种模式叠在一起：
 *
 * <ul>
 *   <li>**责任链**：{@link #linkTo} 把多个校验器串起来，任一环不通过即中断，
 *       后面的环不再执行；</li>
 *   <li>**模板方法**：{@code validate} 是 final 的固定骨架（校验自身 → 交给下一环），
 *       子类只实现 {@code doValidate}，不会漏掉"继续传递"这一步。</li>
 * </ul>
 *
 * <p>这样新增一条规则（比如病毒扫描）只需再写一个子类并挂到链尾，
 * 既不改 Controller 也不改其他校验器。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractClassShouldStartWithAbstractNamingRule")
public abstract class UploadValidator {

    /** 下一个校验节点，null 表示链尾 */
    private UploadValidator next;

    /**
     * 挂接下一个节点。
     *
     * @param nextValidator 下一个校验器
     * @return 传入的校验器，便于链式书写
     */
    public UploadValidator linkTo(UploadValidator nextValidator) {
        this.next = nextValidator;
        return nextValidator;
    }

    /**
     * 固定骨架：先校验自身，通过后交给下一环。
     *
     * @param context 上传上下文
     * @throws UploadRejectedException 任一环拒绝时抛出
     */
    public final void validate(UploadContext context) {
        doValidate(context);
        if (next != null) {
            next.validate(context);
        }
    }

    /**
     * 子类实现的具体校验。
     *
     * @param context 上传上下文
     * @throws UploadRejectedException 校验不通过时抛出
     */
    protected abstract void doValidate(UploadContext context);
}
