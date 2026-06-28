import requests
from config import PUNJAB_DISTRICTS, DISTRICT_SOIL_FALLBACK, OWM_KEY
from logger import log

def get_district_from_coords(lat, lon):
    nearest, min_d = "Ludhiana", float("inf")
    for name, c in PUNJAB_DISTRICTS.items():
        d = ((lat - c["lat"]) ** 2 + (lon - c["lon"]) ** 2) ** 0.5
        if d < min_d: min_d, nearest = d, name
    return nearest

def fetch_weather_owm(lat, lon):
    try:
        cur = requests.get(f"https://api.openweathermap.org/data/2.5/weather?lat={lat}&lon={lon}&appid={OWM_KEY}&units=metric", timeout=10).json()
        current = {
            "temperature": round(cur["main"]["temp"], 1),
            "humidity": cur["main"].get("humidity", 60),
            "wind_speed": round(cur.get("wind", {}).get("speed", 0), 1),
            "rainfall": cur.get("rain", {}).get("1h", 0),
            "clouds": cur.get("clouds", {}).get("all", 0),
            "pressure": cur["main"].get("pressure", 1013),
            "description": cur["weather"][0]["description"],
            "icon": cur["weather"][0]["icon"]
        }
        fc_raw = requests.get(f"https://api.openweathermap.org/data/2.5/forecast?lat={lat}&lon={lon}&appid={OWM_KEY}&units=metric", timeout=10).json()
        forecast = [{"datetime": i["dt_txt"], "temperature": round(i["main"]["temp"], 1), "description": i["weather"][0]["description"]} for i in fc_raw.get("list", [])[:40]]
        return {"current": current, "forecast": forecast, "source": "OpenWeatherMap"}
    except Exception: return {"current": {"temperature": 25, "humidity": 60, "description": "Clear"}, "forecast": []}

def fetch_soil_isric(lat, lon, district):
    try:
        resp = requests.get(f"https://rest.isric.org/soilgrids/v2.0/properties/query?lat={lat}&lon={lon}&property=clay&property=sand&property=silt&property=nitrogen&property=phh2o&property=soc&depth=0-5cm", timeout=30)
        if resp.status_code == 200:
            layers = resp.json().get("properties", {}).get("layers", [])
            def _v(p):
                for l in layers:
                    if l["name"] == p:
                        return l["depths"][0]["values"]["mean"]
                return None
                
            clay_raw  = _v("clay")
            sand_raw  = _v("sand")
            ph_raw    = _v("phh2o")
            n_raw     = _v("nitrogen")
            soc_raw   = _v("soc")

            # Fall back if ISRIC has no data (null or zero = no data for this coordinate)
            if None in (clay_raw, sand_raw, ph_raw) or clay_raw == 0 or ph_raw == 0:
                raise Exception(f"ISRIC has no valid data for lat={lat}, lon={lon}")
            clay = clay_raw / 10
            sand = sand_raw / 10
            silt_raw = _v("silt")
            silt = silt_raw / 10 if silt_raw else round(max(0, 100 - clay - sand), 1)
            return {
                "clay_pct":       round(clay, 1),
                "sand_pct":       round(sand, 1),
                "silt_pct":       round(silt, 1),
                "nitrogen_g_kg":  round(n_raw / 100, 3) if n_raw else 0.0,
                "ph":             round(ph_raw / 10, 2),
                "soc_dg_kg":      round(soc_raw / 10, 1) if soc_raw else 0.0,
                "source":         "ISRIC SoilGrids",
                "district":       district
            }
    except Exception as e:
        log.warning(f"ISRIC error: {e}")
    fb = DISTRICT_SOIL_FALLBACK.get(district, DISTRICT_SOIL_FALLBACK["Ludhiana"])
    clay  = fb["clay"]
    sand  = fb["sand"]
    silt  = round(max(0, 100 - clay - sand), 1)
    return {
        "clay_pct": clay,
        "sand_pct": sand,
        "silt_pct": silt,
        "nitrogen_g_kg": fb["nitrogen"],
        "ph": fb["ph"],
        "soc_dg_kg": round(fb.get("soc", 10.0), 1),
        "source": "ISRIC Regional Data",
        "district": district
    }

def fetch_global_weather(lat, lon):
    try:
        cur = requests.get(f"https://api.openweathermap.org/data/2.5/weather?lat={lat}&lon={lon}&appid={OWM_KEY}&units=metric", timeout=10).json()
        fct = requests.get(f"https://api.openweathermap.org/data/2.5/forecast?lat={lat}&lon={lon}&appid={OWM_KEY}&units=metric", timeout=10).json()
        
        forecast = []
        if "list" in fct:
            for item in fct["list"][:24]:
                forecast.append({
                    "datetime": item.get("dt_txt"),
                    "temperature": item["main"].get("temp"),
                    "humidity": item["main"].get("humidity"),
                    "description": item["weather"][0].get("description"),
                    "wind_speed": item["wind"].get("speed"),
                    "rain_probability": item.get("pop", 0) * 100
                })
        
        return {
            "current": {
                "temperature": cur["main"].get("temp"),
                "humidity": cur["main"].get("humidity"),
                "pressure": cur["main"].get("pressure"),
                "description": cur["weather"][0].get("description"),
                "wind_speed": cur["wind"].get("speed"),
                "clouds": cur["clouds"].get("all"),
                "rainfall": cur.get("rain", {}).get("1h", 0)
            },
            "forecast": forecast,
            "source": "Global Weather Service"
        }
    except Exception as e:
        log.error(f"Weather error: {e}")
        return {"current": {"description": "Weather data unavailable"}, "forecast": [], "source": "Cache/Offline"}
