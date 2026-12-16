package com.example.adminweb.security;

import com.fasterxml.jackson.core.JsonGenerator;
import com.fasterxml.jackson.databind.JsonSerializer;
import com.fasterxml.jackson.databind.SerializerProvider;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Base64;
import java.util.HexFormat;

public final class EncryptedPhoneSerializer extends JsonSerializer<String> {
    private static final String PREFIX = "enc:v1:";
    private static final byte[] AAD = "travel-agent:phone:v1".getBytes(StandardCharsets.UTF_8);

    @Override
    public void serialize(String stored, JsonGenerator output, SerializerProvider provider) throws IOException {
        try {
            String value = decrypt(stored, System.getenv("FIELD_ENCRYPTION_KEY"));
            if (value.matches("[0-9]{8,}")) {
                output.writeString(value.substring(0, 3) + "****" + value.substring(value.length() - 4));
            } else {
                output.writeString("****");
            }
        } catch (GeneralSecurityException | IllegalArgumentException exception) {
            throw new IOException("无法读取加密手机号");
        }
    }

    static String decrypt(String stored, String key) throws GeneralSecurityException {
        if (!stored.startsWith(PREFIX)) return stored;
        if (key == null || !key.trim().matches("[0-9a-fA-F]{64}")) {
            throw new GeneralSecurityException("Invalid FIELD_ENCRYPTION_KEY");
        }
        byte[] payload = Base64.getDecoder().decode(stored.substring(PREFIX.length()));
        if (payload.length < 28) throw new GeneralSecurityException("Invalid encrypted field");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(HexFormat.of().parseHex(key.trim()), "AES"),
            new GCMParameterSpec(128, payload, 0, 12));
        cipher.updateAAD(AAD);
        // Node stores IV, tag, ciphertext. JCE consumes ciphertext followed by the tag.
        byte[] ciphertextAndTag = new byte[payload.length - 12];
        System.arraycopy(payload, 28, ciphertextAndTag, 0, payload.length - 28);
        System.arraycopy(payload, 12, ciphertextAndTag, payload.length - 28, 16);
        return new String(cipher.doFinal(ciphertextAndTag), StandardCharsets.UTF_8);
    }
}
