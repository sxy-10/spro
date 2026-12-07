package com.example.adminweb.security;

import java.io.Serializable;
import java.util.Collection;
import java.util.List;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.userdetails.UserDetails;

/**
 * 登录后的主体。真实实现里 userId / roles / buttons 都来自 Node：
 * {@code /auth/login/account} + {@code /users/me/permissions}。
 *
 * <p>必须 Serializable：会话外置到 Redis 后，SecurityContext 里的 principal 会被
 * JDK 序列化写进 Redis，不可序列化会直接抛 NotSerializableException 导致登录 500。
 */
public record AdminUser(String userId, String username, List<String> roles) implements UserDetails, Serializable {

    @Override
    public Collection<? extends GrantedAuthority> getAuthorities() {
        return roles == null ? List.of() : roles.stream()
                .map(role -> (GrantedAuthority) new SimpleGrantedAuthority("ROLE_" + role))
                .toList();
    }

    @Override
    public String getPassword() {
        // 密码从不下发、也不在本服务保存，真正的校验发生在 Node
        return "";
    }

    @Override
    public String getUsername() {
        return username;
    }

    @Override
    public boolean isAccountNonExpired() {
        return true;
    }

    @Override
    public boolean isAccountNonLocked() {
        return true;
    }

    @Override
    public boolean isCredentialsNonExpired() {
        return true;
    }

    @Override
    public boolean isEnabled() {
        return true;
    }
}
