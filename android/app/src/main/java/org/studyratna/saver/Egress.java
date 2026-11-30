package org.studyratna.saver;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Egress — "mera traffic kis desh se ja raha hai?"
 *
 * KYUN (aapki probe table se):
 *   cf-ray=a62789730e918ade-AMS
 *
 * `AMS` = Amsterdam. User Kanpur (India) me hai. Matlab request India se nahi,
 * Europe ke edge se ja rahi hai = phone par **VPN/proxy ON** hai.
 *
 * Isi wajah se:
 *   - token 16m purana (fresh) hone par bhi player 502 deta hai
 *   - CloudFront signed cookie 403 deta hai (IP-bound)
 *   - pehle jab VPN off tha / India se gaya tha, wahi master 200 de raha tha
 *
 * CloudFront signed cookie IP-restricted ho sakti hai. Token ke andar jo IP
 * likha tha (India wala), aur request jo IP se ja rahi hai (Amsterdam), unka
 * mismatch = 403/502. "IP block" nahi — **IP mismatch**.
 */
final class Egress {

    private Egress() {
    }

    /** "IN / Mumbai / AS55836 / 1.2.3.4" jaisa jawab. Fail par "?". */
    static String describe() {
        String[] urls = {
                "https://ipinfo.io/json",
                "https://ipapi.co/json/",
        };
        for (String u : urls) {
            String body = get(u);
            if (body == null || body.isEmpty()) continue;
            try {
                JSONObject o = new JSONObject(body);
                String ip = o.optString("ip", "");
                String country = o.optString("country", "");
                String city = o.optString("city", "");
                String org = o.optString("org", o.optString("org_name", ""));
                if (ip.isEmpty() && country.isEmpty()) continue;
                StringBuilder sb = new StringBuilder();
                if (!country.isEmpty()) sb.append(country);
                if (!city.isEmpty()) sb.append(" / ").append(city);
                if (!ip.isEmpty()) sb.append(" · ").append(ip);
                if (!org.isEmpty()) sb.append(" · ").append(org);
                return sb.toString();
            } catch (Exception ignored) {
            }
        }
        return "?";
    }

    /** Aapke edge ka code (cf-ray se) — VPN ka sabse seedha saboot. */
    static String cfRayEdge(String ray) {
        if (ray == null || ray.isEmpty()) return "";
        int dash = ray.lastIndexOf('-');
        return dash > 0 ? ray.substring(dash + 1) : "";
    }

    private static String get(String url) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setRequestProperty("User-Agent", Http.UA);
            c.setRequestProperty("Accept", "application/json");
            int code = c.getResponseCode();
            if (code != 200) return null;
            java.io.InputStream in = c.getInputStream();
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            in.close();
            return new String(bo.toByteArray(), "UTF-8");
        } catch (Throwable t) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
