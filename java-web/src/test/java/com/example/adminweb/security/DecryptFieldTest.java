package com.example.adminweb.security;

import com.example.adminweb.orm.entity.SysUser;
import com.example.adminweb.orm.entity.TourOrder;
import com.example.adminweb.orm.service.OpsQueryService;
import com.example.adminweb.orm.web.OrmQueryController;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.security.GeneralSecurityException;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class DecryptFieldTest {
    private static final String FIXTURE_KEY = "01".repeat(32);
    private static final String ENCRYPTED_PHONE = "enc:v1:AgICAgICAgICAgIC3qlHv+fRIIAFFBwz1TqHDTbl8Xl6Z/HM4f+I";

    @Test
    void decryptsNodeAesGcmFormat() throws Exception {
        assertEquals("13800001234", EncryptedPhoneSerializer.decrypt(ENCRYPTED_PHONE, FIXTURE_KEY));
        assertThrows(GeneralSecurityException.class,
            () -> EncryptedPhoneSerializer.decrypt(ENCRYPTED_PHONE, "02".repeat(32)));
    }

    @Test
    void annotatedFieldMasksLegacyValues() throws Exception {
        SysUser user = new SysUser();
        user.setPhone("13800001234");
        ObjectMapper mapper = new ObjectMapper();
        assertEquals("138****1234", mapper.readTree(mapper.writeValueAsString(user)).get("phone").asText());
    }

    @Test
    void orderContactEndpointUsesMaskedResponse() throws Exception {
        var queries = mock(OpsQueryService.class);
        var order = new TourOrder();
        order.setId(7L);
        order.setContactPhone(FIXTURE_KEY.equals(System.getenv("FIELD_ENCRYPTION_KEY"))
            ? ENCRYPTED_PHONE : "13800001234");
        when(queries.orderContact(7L)).thenReturn(order);
        var mvc = MockMvcBuilders.standaloneSetup(new OrmQueryController(queries)).build();
        mvc.perform(get("/api/orm/orders/7/contact"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.orderId").value(7))
            .andExpect(jsonPath("$.data.contactPhone").value("138****1234"));
        mvc.perform(get("/api/orm/orders/8/contact")).andExpect(status().isNotFound());
    }
}
