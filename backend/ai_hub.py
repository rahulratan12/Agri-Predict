import requests, re
from config import SECRET_KEYS
from logger import log

def compress_agri_data(weather, soil, crop=None, dist=None):
    """Compresses raw data into symbolic tokens for ~80% token saving."""
    w = weather.get("current", {})
    t = w.get("temperature", 25)
    h = w.get("humidity", 60)
    rain = "YES" if w.get("rainfall", 0) > 0 else "NO"
    
    ph = soil.get("ph", 7.0)
    n = soil.get("nitrogen_g_kg", 0)
    
    parts = [
        f"TEMP={'HIGH' if t > 33 else 'LOW' if t < 15 else 'OPT'}",
        f"HUM={'HIGH' if h > 80 else 'OPT'}",
        f"RAIN={rain}",
        f"PH={'ACID' if ph < 6.5 else 'BASE' if ph > 7.5 else 'OPT'}",
        f"N={'LOW' if n < 1.5 else 'OPT'}",
        f"DIST={dist or 'PUNJAB'}"
    ]
    if crop: parts.append(f"CROP={crop.upper()}")
    return ";".join(parts)

def query_agri_brain(prompt: str, system_role: str = "Senior Agronomist") -> str:
    """Multi-Engine Router: Groq -> Together -> HF -> Gemini."""
    
    # 1. Groq (Primary)
    try:
        resp = requests.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={"Authorization": f"Bearer {SECRET_KEYS['GROQ']}"},
            json={
                "model": "llama-3.1-8b-instant",
                "messages": [{"role": "system", "content": system_role}, {"role": "user", "content": prompt}],
                "max_tokens": 800
            }, timeout=10
        )
        if resp.status_code == 200: 
            log.info("✅ Agri-Brain: Groq success")
            return resp.json()["choices"][0]["message"]["content"].strip()
        else:
            log.warning(f"⚠️ Groq fail: {resp.status_code} - {resp.text}")
    except Exception as e: 
        log.error(f"❌ Groq error: {e}")

    # 2. Together AI (Secondary)
    try:
        resp = requests.post(
            "https://api.together.xyz/v1/chat/completions",
            headers={"Authorization": f"Bearer {SECRET_KEYS['TOGETHER']}"},
            json={
                "model": "mistralai/Mixtral-8x7B-Instruct-v0.1",
                "messages": [{"role": "system", "content": system_role}, {"role": "user", "content": prompt}],
                "max_tokens": 800
            }, timeout=8
        )
        if resp.status_code == 200:
            log.info("✅ Agri-Brain: Together success")
            return resp.json()["choices"][0]["message"]["content"].strip()
        else:
            log.warning(f"⚠️ Together fail: {resp.status_code} - {resp.text}")
    except Exception as e:
        log.error(f"❌ Together error: {e}")

    # 3. Gemini (Tertiary)
    try:
        gemini_key = SECRET_KEYS.get("GEMINI")
        if gemini_key:
            resp = requests.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}",
                json={
                    "contents": [{"parts": [{"text": f"System: {system_role}\n\nUser: {prompt}"}]}],
                    "generationConfig": {"maxOutputTokens": 800, "temperature": 0.7}
                },
                timeout=12
            )
            if resp.status_code == 200:
                data = resp.json()
                text = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "").strip()
                if text:
                    log.info("✅ Agri-Brain: Gemini success")
                    return text
            else:
                log.warning(f"⚠️ Gemini fail: {resp.status_code} - {resp.text[:200]}")
    except Exception as e:
        log.error(f"❌ Gemini error: {e}")

    return "System busy. Follow standard Punjab regional guidelines for current season."

def generate_advisory_intelligent(weather, soil, yield_pred, crop, dist):
    compressed = compress_agri_data(weather, soil, crop, dist)
    prompt = f"DATA: {compressed}; YIELD: {yield_pred.get('value')}kg/ha. Provide Bullet Advisory, Market, Alerts. Max 10 words per bullet."
    return query_agri_brain(prompt)
