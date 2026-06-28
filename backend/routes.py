import os
from flask import request, jsonify, send_file, send_from_directory, Blueprint
from datetime import datetime
import requests

from ml_engine import MODEL_CACHE, TF_AVAILABLE, detect_disease_local, predict_yield
from data_fetchers import fetch_global_weather, fetch_soil_isric, get_district_from_coords
from ai_hub import generate_advisory_intelligent, query_agri_brain, compress_agri_data
from rulebook import normalize_disease_name, NORMALIZED_RULEBOOK, DISEASE_RULEBOOK
from config import MANDI_API_KEY, MANDI_RESOURCE_ID, DISTRICT_SOIL_FALLBACK, MODELS_DIR
from logger import log
from fertilizer_logic import calculate_nutrient_gap, convert_deficit_to_commercial

api_bp = Blueprint('api', __name__)
app = api_bp  # Quick alias to avoid changing all @app.route decorators below

@app.route("/api/predict", methods=["POST"])
def api_predict():
    try:
        data = request.get_json() or {}
        dist = data.get("District_Name", "Ludhiana")
        crop = data.get("Crop", "Wheat")
        lat = data.get("lat", 30.9); lon = data.get("lon", 75.85)
        weather = fetch_global_weather(lat, lon)
        soil = fetch_soil_isric(lat, lon, dist)
        yield_res = predict_yield(weather, soil, dist, crop, area=data.get("Area", 1.0))
        advisory_text = generate_advisory_intelligent(weather, soil, yield_res, crop, dist)
        advisory = [{"title": "AgriNet Intelligence Hub", "description": advisory_text}]
        return jsonify({
            "district": dist, "crop": crop, "yield_prediction": yield_res,
            "advisory": advisory, "weather": weather, "soil": soil
        })
    except Exception as e: return jsonify({"error": str(e)}), 500


@app.route("/api/weather", methods=["GET"])
def api_weather():
    lat = request.args.get("lat", 30.9); lon = request.args.get("lon", 75.8)
    return jsonify(fetch_global_weather(lat, lon))

@app.route("/api/sowing", methods=["GET"])
def api_sowing():
    lat = request.args.get("lat", 30.9); lon = request.args.get("lon", 75.8)
    weather = fetch_global_weather(lat, lon)
    soil = fetch_soil_isric(lat, lon, "Ludhiana")
    temp = weather.get("current", {}).get("temperature", 25)
    rain = weather.get("current", {}).get("rainfall", 0)
    ph = soil.get("ph", 7.0)
    score = 0
    if 18 <= temp <= 32: score += 40
    if 0.5 <= rain <= 10: score += 30
    if 6.0 <= ph <= 8.0: score += 30
    return jsonify({"score": score, "status": "Optimal" if score > 70 else "Favorable", "recommendation": "Conditions stable."})

@app.route("/api/recommend-crop-ml", methods=["POST"])
def api_recommend_crop_ml():
    """ML-powered crop recommendation using trained final_crop_rec.pkl model."""
    data = request.get_json() or {}
    try:
        # Extract 7 features matching the Kaggle dataset
        n = float(data.get("Nitrogen", 90))
        p = float(data.get("Phosphorus", 42))
        k = float(data.get("Potassium", 43))
        temp = float(data.get("Temperature", 25))
        humidity = float(data.get("Humidity", 80))
        ph = float(data.get("Soil_pH", 6.5))
        rainfall = float(data.get("Rainfall", 200))
        
        feature_list = [n, p, k, temp, humidity, ph, rainfall]
        
        predicted_crop = "Rice"  # Default fallback
        model_used = "Heuristic Fallback"

        CROP_CLASSES = [
            'apple', 'banana', 'blackgram', 'chickpea', 'coconut', 'coffee', 'cotton', 
            'grapes', 'jute', 'kidneybeans', 'lentil', 'maize', 'mango', 'mothbeans', 
            'mungbean', 'muskmelon', 'orange', 'papaya', 'pigeonpeas', 'pomegranate', 
            'rice', 'watermelon'
        ]

        if MODEL_CACHE.get("crop_rec_loaded"):
            try:
                features = [feature_list]
                raw_pred = int(MODEL_CACHE["crop_rec_model"].predict(features)[0])
                if 0 <= raw_pred < len(CROP_CLASSES):
                    predicted_crop = CROP_CLASSES[raw_pred].capitalize()
                else:
                    predicted_crop = str(raw_pred)
                model_used = "Gaussian Naive Bayes (Kaggle Dataset)"
            except Exception as e:
                log.error(f"Crop ML Inner Error: {e}")

        # Generate Gemini AI Advisory
        advisory = ""
        advisory_status = "success"
        try:
            prompt = (
                f"You are AgriNet Pro's senior agronomist AI. Our advanced ML model has analyzed the soil and weather conditions "
                f"(N={n}, P={p}, K={k}, pH={ph}, Temp={temp}°C, Rainfall={rainfall}mm, Humidity={humidity}%) "
                f"and predicted '{predicted_crop}' as the optimal crop.\n\n"
                f"1. Explain in 2-3 sentences why '{predicted_crop}' is the best choice for these conditions.\n"
                f"2. Suggest 2 alternative crops that could also perform well, with brief reasoning.\n"
                f"3. Provide one actionable tip for maximizing yield.\n\n"
                f"Keep it professional, concise, and farmer-friendly. Max 150 words."
            )
            advisory = query_agri_brain(prompt, system_role="AgriNet Pro Senior Agronomist. Always recommend our ML model's prediction as primary choice.")
            if "System busy" in advisory:
                advisory_status = "api_limit"
                advisory = "⚠️ AI Advisory: System API limits reached. Displaying ML prediction results only."
        except:
            advisory_status = "api_limit"
            advisory = "⚠️ AI Advisory: Service temporarily unavailable. Displaying ML prediction results only."

        return jsonify({
            "status": "success",
            "predicted_crop": str(predicted_crop),
            "model": model_used,
            "inputs": {"N": n, "P": p, "K": k, "pH": ph, "Temp": temp, "Rainfall": rainfall, "Humidity": humidity},
            "advisory": advisory,
            "advisory_status": advisory_status
        })
    except Exception as e:
        log.error(f"Crop Recommendation Error: {e}")
        return jsonify({"status": "error", "error": str(e)}), 500

@app.route("/api/recommend-fertilizer-ml", methods=["POST"])
def api_recommend_fertilizer_ml():
    """ML-powered fertilizer recommendation using trained final_fert_rec.pkl model."""
    data = request.get_json() or {}
    try:
        # Extract 8 features from user input
        current_n = float(data.get("Current_N", 40))
        current_p = float(data.get("Current_P", 20))
        current_k = float(data.get("Current_K", 15))
        target_crop_id = int(data.get("Target_Crop_ID", 0))
        target_yield = float(data.get("Target_Yield", 4500))
        soil_ph = float(data.get("Soil_pH", 7.0))
        rainfall = float(data.get("Rainfall", 200))
        app_efficiency = float(data.get("Application_Efficiency", 0.85))
        crop_name = data.get("Crop_Name", "Wheat")

        # Use the encoder if available to get the correct Crop ID
        if MODEL_CACHE.get("fert_crop_encoder"):
            try:
                # The model expects IDs matching its specific label encoder classes
                if crop_name in MODEL_CACHE["fert_crop_encoder"].classes_:
                    target_crop_id = MODEL_CACHE["fert_crop_encoder"].transform([crop_name])[0]
                else:
                    # If crop not in model, we can't use the ML model accurately
                    log.warning(f"Crop '{crop_name}' not supported by Fertilizer ML model.")
                    return jsonify({
                        "status": "warning",
                        "error": f"Fertilizer ML model was not trained for '{crop_name}'. Showing rule-based fallback.",
                        "crop": crop_name,
                        "fertilizers": {"Urea_kg": 110, "DAP_kg": 55, "MOP_kg": 20},
                        "model": "Rule-based Fallback"
                    })
            except Exception as e:
                log.error(f"Encoding Error: {e}")

        # CRITICAL: Feature vector must match training order and units
        # Order: N, P, K, Crop_ID, Yield (Tons), pH, Rain, Efficiency
        feature_list = [
            current_n, 
            current_p, 
            current_k, 
            int(target_crop_id), 
            target_yield / 1000.0,  # Convert kg to tons as per reference script
            soil_ph, 
            rainfall, 
            app_efficiency
        ]
        log.info(f"DEBUG_FERT: Feature List = {feature_list}")

        # Default heuristic values
        urea_kg, dap_kg, mop_kg = 110, 55, 20
        model_used = "Heuristic Fallback"

        if MODEL_CACHE.get("fert_rec_loaded"):
            try:
                import numpy as np
                features = np.array([feature_list])
                
                # Use the dedicated fertilizer scaler if available
                if MODEL_CACHE.get("fert_scaler"):
                    features = MODEL_CACHE["fert_scaler"].transform(features)
                    log.info(f"DEBUG_FERT: Scaled Features = {features.tolist()}")
                else:
                    log.warning("DEBUG_FERT: Scaler NOT found in MODEL_CACHE!")
                
                preds = MODEL_CACHE["fert_rec_model"].predict(features)[0]
                log.info(f"DEBUG_FERT: Raw Prediction = {preds.tolist()}")
                
                if hasattr(preds, '__len__') and len(preds) >= 3:
                    urea_kg = round(float(preds[0]), 2)
                    dap_kg = round(float(preds[1]), 2)
                    mop_kg = round(float(preds[2]), 2)
                else:
                    urea_kg = round(float(preds), 2)
                model_used = "AgriNet Tournament Fertilizer Model (XGBoost)"
            except Exception as e:
                log.error(f"Fertilizer ML Inner Error: {e}")

        # --- PAU SCIENTIFIC GAP CALCULATION (NEW) ---
        target_yield_tons = target_yield / 1000.0
        current_soil_npk = {"N": current_n, "P": current_p, "K": current_k}
        
        pau_gap = calculate_nutrient_gap(crop_name, target_yield_tons, current_soil_npk)
        pau_commercial = convert_deficit_to_commercial(pau_gap, efficiency=app_efficiency)
        
        # Log comparison
        log.info(f"COMPARISON [{crop_name}]: ML(U:{urea_kg}, D:{dap_kg}, M:{mop_kg}) | PAU(U:{pau_commercial['Urea_kg']}, D:{pau_commercial['DAP_kg']}, M:{pau_commercial['MOP_kg']})")
        # --------------------------------------------

        # Generate Gemini AI Advisory
        advisory = ""
        advisory_status = "success"
        try:
            prompt = (
                f"You are AgriNet Pro's fertilizer specialist AI. Our ML model has analyzed the soil nutrient profile "
                f"(Current N={current_n}kg, P={current_p}kg, K={current_k}kg, pH={soil_ph}, Target Yield={target_yield}kg/ha for '{crop_name}') "
                f"and recommended: Urea={urea_kg}kg/acre, DAP={dap_kg}kg/acre, MOP={mop_kg}kg/acre.\n\n"
                f"1. Explain why this fertilizer ratio is optimal for the target crop and conditions.\n"
                f"2. Suggest one organic alternative or supplement.\n"
                f"3. Warn about any risks of over-fertilization with these quantities.\n\n"
                f"Keep it professional, concise, and farmer-friendly. Max 150 words."
            )
            advisory = query_agri_brain(prompt, system_role="AgriNet Pro Fertilizer Specialist. Always validate our ML model's recommendation as primary choice.")
            if "System busy" in advisory:
                advisory_status = "api_limit"
                advisory = "⚠️ AI Advisory: System API limits reached. Displaying ML prediction results only."
        except:
            advisory_status = "api_limit"
            advisory = "⚠️ AI Advisory: Service temporarily unavailable. Displaying ML prediction results only."

        return jsonify({
            "status": "success",
            "fertilizers": {"Urea_kg": urea_kg, "DAP_kg": dap_kg, "MOP_kg": mop_kg},
            "pau_technical_data": {
                "gap": pau_gap,
                "commercial": pau_commercial
            },
            "model": model_used,
            "crop": crop_name,
            "inputs": {"N": current_n, "P": current_p, "K": current_k, "Target_Yield": target_yield, "pH": soil_ph},
            "advisory": advisory,
            "advisory_status": advisory_status
        })
    except Exception as e:
        log.error(f"Fertilizer Recommendation Error: {e}")
        return jsonify({"status": "error", "error": str(e)}), 500

@app.route("/api/intelligence-hub", methods=["POST"])
def api_intelligence_hub():
    """Dedicated event-triggered endpoint for the Agri-Intelligence Hub."""
    data = request.get_json() or {}
    lat  = data.get("lat", 30.9)
    lon  = data.get("lon", 75.85)
    dist = data.get("District_Name", "Ludhiana")
    mode = data.get("mode", "auto")
    
    # Inputs (Soil + Environment)
    if mode == "auto":
        # Mode A: Live Auto-Detect (use district fallback)
        soil_fallback = DISTRICT_SOIL_FALLBACK.get(dist, DISTRICT_SOIL_FALLBACK["Ludhiana"])
        n = soil_fallback.get("nitrogen", 1.8)
        p = soil_fallback.get("phosphorus", 0.5)
        k = soil_fallback.get("potassium", 0.8)
        ph = soil_fallback.get("ph", 7.0)
    else:
        # Mode B: Farmer's Custom Input
        n = float(data.get("nitrogen", 1.8))
        p = float(data.get("phosphorus", 0.5))
        k = float(data.get("potassium", 0.8))
        ph = float(data.get("ph", 7.0))
    
    try:
        # Fetch Weather
        weather = fetch_global_weather(lat, lon)
        soil_isric = fetch_soil_isric(lat, lon, dist)
        
        # STEP 1: Run Local ML Models (.pkl) with Fallback
        predicted_crop = "Wheat" # Default
        if MODEL_CACHE.get("crop_rec_loaded"):
            try:
                w_curr = weather.get("current", {})
                t    = float(data.get("temperature", w_curr.get("temperature", 25)))
                rain = float(data.get("rainfall", w_curr.get("rainfall", 50)))
                hum  = float(data.get("humidity", w_curr.get("humidity", 60)))
                
                feature_list = [
                    n, p, k, ph, 
                    t, t-4, t+4, 
                    rain, hum,
                    0, 
                    soil_isric.get("soc_dg_kg", 100) / 10.0
                ]
                
                if MODEL_CACHE.get("crop_scaler"):
                    features = MODEL_CACHE["crop_scaler"].transform([feature_list])
                else:
                    features = [feature_list]
                    
                raw_pred = MODEL_CACHE["crop_rec_model"].predict(features)[0]
                
                if MODEL_CACHE.get("crop_label_encoder"):
                    predicted_crop = MODEL_CACHE["crop_label_encoder"].inverse_transform([raw_pred])[0]
                else:
                    predicted_crop = str(raw_pred)
            except Exception as e:
                log.error(f"Intelligence Hub ML Inner Error: {e}")

            # Production-based recommendation removed as per GaussianNB unification
            production_rec = None

        # STEP 2: Fertilizer Calculation (PAU Scientific Gap)
        # Assuming yield goal is base yield from config or a default 4.5 Tons
        from config import CROP_YIELD_BASES
        crop_base = CROP_YIELD_BASES.get(predicted_crop, {"base": 4500})
        target_yield_kg = crop_base["base"]
        
        target_yield_tons = target_yield_kg / 1000.0
        current_soil_npk = {"N": n, "P": p, "K": k}
        
        pau_gap = calculate_nutrient_gap(predicted_crop, target_yield_tons, current_soil_npk)
        pau_commercial = convert_deficit_to_commercial(pau_gap, efficiency=0.7)
        
        urea_kg = pau_commercial["Urea_kg"]
        dap_kg  = pau_commercial["DAP_kg"]
        mop_kg  = pau_commercial["MOP_kg"]
        
        # STEP 3: Symbolic Compression
        compressed_state = compress_agri_data(weather, soil_isric, crop=predicted_crop, dist=dist)
        
        # STEP 4: Trigger API Router for Reasoning
        prompt = (
            f"CROP:{predicted_crop}. STATE:{compressed_state}. MODE:{mode.upper()}. "
            "Generate 3 precise bullet points (<10 words each) for: "
            "1. ADVISORY (field strategy), 2. ALERTS (risk), 3. MARKET (trend). "
            "STRICT FORMAT: ADVISORY: [bullet1|bullet2|bullet3] ALERTS: [bullet1|bullet2|bullet3] MARKET: [bullet1|bullet2|bullet3]"
        )
        raw_reasoning = query_agri_brain(prompt, system_role="You are a strict Agri-Intelligence API. Return ONLY the requested format.")
        
        # Parse Reasoning with robust fallbacks
        advisory, alerts, market = [], [], []
        try:
            if "ALERTS:" in raw_reasoning and "MARKET:" in raw_reasoning:
                parts = raw_reasoning.split("ALERTS:")
                adv_part = parts[0].replace("ADVISORY:", "").strip()
                advisory = [b.strip() for b in adv_part.replace("[", "").replace("]", "").split("|") if b.strip()]
                
                parts2 = parts[1].split("MARKET:")
                alt_part = parts2[0].strip()
                alerts = [b.strip() for b in alt_part.replace("[", "").replace("]", "").split("|") if b.strip()]
                
                mkt_part = parts2[1].strip()
                market = [b.strip() for b in mkt_part.replace("[", "").replace("]", "").split("|") if b.strip()]
            else:
                raise ValueError("Invalid format")
        except:
            advisory = [raw_reasoning[:100] if raw_reasoning else "Monitoring active"]
            alerts = ["Maintain regional guidelines"]
            market = ["Local market stable"]

        return jsonify({
            "status": "success",
            "mode": mode,
            "ml_data": {
                "crop": str(predicted_crop),
                "production_based_crop": production_rec.get("predicted_crop") if production_rec else None,
                "fertilizers": {"urea": urea_kg, "dap": dap_kg, "mop": mop_kg}
            },
            "llm_reasoning": {
                "advisory": advisory[:3],
                "alerts": alerts[:3],
                "market": market[:3]
            }
        })
    except Exception as e:
        log.error(f"Intelligence Hub Fatal Error: {e}")
        return jsonify({
            "status": "fallback",
            "error": str(e),
            "ml_data": {"crop": "Wheat", "fertilizers": {"urea": 110, "dap": 55, "mop": 20}},
            "llm_reasoning": {
                "advisory": ["Monitor soil moisture", "Ensure balanced NPK", "Check for pest activity"],
                "alerts": ["Regional condition monitoring active"],
                "market": ["Market prices stable"]
            }
        })

@app.route("/api/soil", methods=["GET"])
def api_soil():
    lat  = float(request.args.get("lat", 30.9))
    lon  = float(request.args.get("lon", 75.85))
    dist = request.args.get("district", get_district_from_coords(lat, lon))
    return jsonify(fetch_soil_isric(lat, lon, dist))

@app.route("/api/health", methods=["GET"])
def api_health():
    return jsonify({
        "status": "ok",
        "models": {
            "keras_loaded":     MODEL_CACHE["keras_loaded"],
            "torch_loaded":     MODEL_CACHE["torch_loaded"],
            "crop_rec_loaded":  MODEL_CACHE["crop_rec_loaded"],
            "fert_rec_loaded":  MODEL_CACHE["fert_rec_loaded"],
        },
        "active_inference": {
            "disease": "Local CNN (Standard)"
        },
        "tf_available":     TF_AVAILABLE,
        "timestamp":        datetime.utcnow().isoformat() + "Z"
    })

@app.route("/api/ping", methods=["GET"])
def api_ping():
    return jsonify({"status": "pong", "timestamp": datetime.utcnow().isoformat()})

@app.route("/api/browser-log", methods=["POST"])
def api_browser_log():
    data = request.get_json() or {}
    msg = data.get("msg", "")
    log.info(f"BROWSER_LOG: {msg}")
    return jsonify({"status": "logged"})

@app.route("/api/AgriMarket", methods=["GET"])
def api_agrimarket():
    district = request.args.get("district", "")
    limit    = int(request.args.get("limit", 500))
    try:
        params = {
            "api-key": MANDI_API_KEY,
            "format":  "json",
            "limit":   limit,
            "filters[state.keyword]": "Punjab",
        }
        if district:
            params["filters[district.keyword]"] = district
        resp = requests.get(
            f"https://api.data.gov.in/resource/{MANDI_RESOURCE_ID}",
            params=params, timeout=30
        )
        if resp.status_code == 200:
            data = resp.json()
            return jsonify({"records": data.get("records", []), "total": data.get("total", 0), "source": "data.gov.in"})
        return jsonify({"records": [], "error": f"AgriMarket API: {resp.status_code}"}), resp.status_code
    except Exception as e:
        log.error(f"AgriMarket proxy error: {e}")
        return jsonify({"records": [], "error": str(e)}), 500

@app.route("/api/get-gemini-alerts", methods=["GET"])
def api_get_gemini_alerts():
    dist = request.args.get("district", "Ludhiana")
    lat = request.args.get("lat", 30.9); lon = request.args.get("lon", 75.8)
    
    try:
        weather = fetch_global_weather(lat, lon)
        soil = fetch_soil_isric(lat, lon, dist)
        
        w_curr = weather.get("current", {})
        temp = w_curr.get("temperature", 25)
        rain = w_curr.get("rainfall", 0)
        hum = w_curr.get("humidity", 60)
        
        prompt = (
            f"You are AgriPredit's regional alert system. Analyze current conditions in {dist}, Punjab: "
            f"Temp {temp}°C, Rainfall {rain}mm/hr, Humidity {hum}%. "
            "Generate exactly 3 professional agricultural alerts/warnings for the next 24 hours. "
            "Each alert must be 1 concise sentence. Focus on irrigation, pest risk, and harvest safety. "
            "Return ONLY the 3 sentences, each on a new line."
        )
        
        raw_alerts = query_agri_brain(prompt, system_role="Regional Agricultural Alert System. Professional and concise.")
        alerts = [line.strip() for line in raw_alerts.split('\n') if line.strip()][:3]
        
        if not alerts:
            alerts = ["Weather monitoring active for the region.", "Ensure optimal irrigation based on soil moisture.", "Check local mandi price trends for best returns."]
            
        return jsonify({"status": "success", "alerts": alerts, "district": dist})
    except Exception as e:
        log.error(f"Gemini Alerts Error: {e}")
        return jsonify({"status": "error", "alerts": ["Alert system temporarily unavailable."], "district": dist})

@app.route("/api/advisory-multilingual", methods=["POST"])
def api_advisory_multilingual():
    data     = request.get_json() or {}
    lang     = data.get("language", "en")
    district = data.get("district", "Ludhiana")
    ctx      = data.get("data", {})

    temp = ctx.get("temp", 25)
    hum  = ctx.get("hum", 60)
    ph   = ctx.get("ph", 7.0)

    lang_names = {"en": "English", "hi": "Hindi", "pa": "Punjabi", "te": "Telugu"}
    lang_label = lang_names.get(lang, "English")

    prompt = data.get("custom_prompt")
    if not prompt:
        prompt = (
            f"You are an agricultural expert. Write a concise advisory in {lang_label} for farmers in {district}, Punjab. "
            f"Current conditions: Temperature {temp}°C, Humidity {hum}%, Soil pH {ph}. "
            f"Cover: 1) Irrigation advice 2) Pest/disease risk 3) Market opportunity. "
            f"Use short sentences. 3 paragraphs max. Write ONLY in {lang_label}."
        )
    advisory_text = query_agri_brain(prompt, system_role=f"Agricultural advisor. Reply ONLY in {lang_label}.")
    return jsonify({"advisory": advisory_text, "language": lang, "district": district})

@app.route("/api/get-expert-advice", methods=["POST"])
def api_expert_advice():
    data = request.get_json() or {}
    disease = data.get("disease", "Unknown")
    crop = data.get("crop", "Unknown")
    
    log.info(f"Expert advice requested for: {disease} ({crop})")
    
    norm_name = normalize_disease_name(disease)
    rule_key = NORMALIZED_RULEBOOK.get(norm_name, disease)
    
    from rulebook import get_expert_data
    expert_data = get_expert_data(rule_key, lang='en')

    return jsonify({
        "status": "success",
        "disease": disease,
        "crop": crop,
        "id_summary": expert_data.get("id_summary", "N/A"),
        "about": expert_data.get("about", "N/A"),
        "reason": expert_data.get("reason", "N/A"),
        "management": expert_data.get("management", "N/A"),
        "treatment": expert_data.get("treatment", "N/A"),
        "note": expert_data.get("note", "N/A"),
        "wiki_link": expert_data.get("wiki_link", "#")
    })

@app.route('/api/detect-disease', methods=['POST'])
def api_detect_disease():
    try:
        data = request.json
        if not data or 'image' not in data:
            return jsonify({"error": "No image data provided"}), 400
        
        lang = data.get("language", "en")
        res = detect_disease_local(data['image'])
        if "error" in res:
            return jsonify(res), 200 # Return local error as part of response
            
        # Integrate language-specific rulebook data
        norm_name = normalize_disease_name(res.get("disease", ""))
        rule_key = NORMALIZED_RULEBOOK.get(norm_name, res.get("disease", ""))
        
        from rulebook import get_expert_data
        expert_data = get_expert_data(rule_key, lang='en')
        # AI translation disabled per user request
        
        # Populate all 7 sections from the rulebook
        res["id_summary"] = expert_data.get("id_summary", "N/A")
        res["about"] = expert_data.get("about", "N/A")
        res["reason"] = expert_data.get("reason", "N/A")
        res["management"] = expert_data.get("management", "N/A")
        res["treatment"] = expert_data.get("treatment", "N/A")
        res["note"] = expert_data.get("note", "N/A")
        res["wiki_link"] = expert_data.get("wiki_link", "#")

        return jsonify(res)
    except Exception as e:
        log.error(f"Detection failed: {e}")
        return jsonify({"error": str(e)}), 500

from flask import send_from_directory

@app.route("/")
def index():
    try:
        # Serve the new separated frontend index.html
        ui_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "frontend", "index.html")
        resp = send_file(ui_path, mimetype='text/html')
        resp.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
        resp.headers['Pragma'] = 'no-cache'
        resp.headers['Expires'] = '0'
        return resp
    except Exception as e:
        return f"Backend Error: UI file not found at {ui_path}. Details: {str(e)}", 500

@app.route("/assets/<path:path>")
def serve_assets(path):
    assets_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "frontend", "assets")
    return send_from_directory(assets_dir, path)

def register_routes(main_app):
    main_app.register_blueprint(api_bp)
