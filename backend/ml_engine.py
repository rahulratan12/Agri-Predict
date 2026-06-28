import os, time, random, base64, pickle, joblib
from io import BytesIO
from PIL import Image

import torch
import torch.nn as nn
import torchvision.models as models
import torchvision.transforms as transforms
try:
    import tensorflow as tf
    TF_AVAILABLE = True
except ImportError:
    TF_AVAILABLE = False
TORCH_AVAILABLE = True

from config import *
from rulebook import DISEASE_CLASSES, NUM_CLASSES, normalize_disease_name, NORMALIZED_RULEBOOK, DISEASE_RULEBOOK
from logger import log

MODEL_CACHE = {
    "keras_model":           None,
    "feature_scaler":        None,
    "target_scaler":         None,
    "keras_loaded":          False,
    "feature_scaler_loaded": False,
    "target_scaler_loaded":  False,
    "torch_loaded":          False,
    "crop_rec_model":        None,
    "fert_rec_model":        None,
    "crop_label_encoder":    None,
    "soil_type_encoder":     None,
    "crop_scaler":           None,
    "fert_crop_encoder":     None,
    "fert_scaler":           None,
    "state_encoder":         None,
    "district_encoder":      None,
    "prod_rec_loaded":       False,
}

def load_models():
    if TF_AVAILABLE:
        try:
            if KERAS_MODEL_PATH.exists():
                MODEL_CACHE["keras_model"]  = tf.keras.models.load_model(str(KERAS_MODEL_PATH))
                MODEL_CACHE["keras_loaded"] = True
                log.info("✅ TF LSTM loaded")
        except Exception as exc: log.error(f"❌ TF error: {exc}")

    if TORCH_AVAILABLE:
        try:
            if PYTORCH_MODEL_PATH.exists():
                model = models.mobilenet_v2(weights=None)
                model.classifier[1] = nn.Linear(model.classifier[1].in_features, NUM_CLASSES)
                model.load_state_dict(torch.load(PYTORCH_MODEL_PATH, map_location="cpu"))
                model.eval()
                MODEL_CACHE["torch_model"]  = model
                MODEL_CACHE["torch_loaded"] = True
                log.info("✅ PyTorch Disease Model loaded")
        except Exception as exc: log.error(f"❌ PyTorch error: {exc}")

    for fpath, ck, lk, label in [
        (FEATURE_SCALER_PATH, "feature_scaler", "feature_scaler_loaded", "feature_scaler"),
        (TARGET_SCALER_PATH,  "target_scaler",  "target_scaler_loaded",  "target_scaler"),
    ]:
        try:
            if fpath.exists():
                with open(fpath, "rb") as f: MODEL_CACHE[ck] = pickle.load(f)
                MODEL_CACHE[lk] = True
        except Exception as exc: log.error(f"❌ {label} error: {exc}")

    # Local .pkl Models
    for model_name, file_name, loaded_key in [
        ("crop_rec_model", "GaussianNB.pkl", "crop_rec_loaded"),
        ("fert_rec_model", "final_fert_rec.pkl", "fert_rec_loaded")
    ]:
        try:
            path = MODELS_DIR / file_name
            if path.exists():
                MODEL_CACHE[model_name] = joblib.load(str(path))
                MODEL_CACHE[loaded_key] = True
                log.info(f"✅ {file_name} loaded")
        except Exception as exc: log.error(f"❌ {file_name} error: {exc}")

    # Encoders for Fertilizer model only
    for ck, file_name in [
        ("fert_crop_encoder",  "fert_crop_feature_encoder.pkl"),
        ("soil_type_encoder",  "soil_type_encoder.pkl"),
    ]:
        try:
            path = MODELS_DIR / file_name
            if path.exists():
                MODEL_CACHE[ck] = joblib.load(str(path))
                log.info(f"✅ Encoder {file_name} loaded")
        except Exception as exc: log.error(f"❌ Encoder {file_name} error: {exc}")

    try:
        path = MODELS_DIR / "tournament_scaler_fert.pkl"
        if path.exists():
            MODEL_CACHE["fert_scaler"] = joblib.load(str(path))
            log.info("✅ Tournament Fertilizer Scaler loaded")
    except Exception as exc: log.error(f"❌ Fertilizer Scaler error: {exc}")

def predict_yield(weather, soil, District_Name, Crop="Wheat", Season="Rabi", area=1.0):
    crop_info = CROP_YIELD_BASES.get(Crop, CROP_YIELD_BASES["Wheat"])
    baseline = crop_info["base"]
    temp = weather.get("current", {}).get("temperature", 25)
    ph = soil.get("ph", 7.0)
    n  = soil.get("nitrogen_g_kg", 1.5)
    clay = soil.get("clay_pct", 25.0)

    temp_score   = max(0.0, 1 - abs(temp - crop_info["temp_opt"]) / 15)
    ph_score     = max(0.0, 1 - abs(ph - 7.0) / 2)
    n_score      = min(1.0, n / 2.5)
    clay_score   = 0.85 if 20 <= clay <= 45 else 0.55
    season_match = 1.0 if crop_info["season"] == Season else 0.75

    score = (temp_score + ph_score + n_score + clay_score + season_match) / 5
    health_index = 0.8 + (0.4 * score)
    y_ha = baseline * health_index

    return {
        "value":      round(y_ha, 1),
        "final_yield": round(y_ha, 1),
        "confidence": round(score * 100, 0),
        "model":      "AgriNet Multi-Crop Engine",
        "regional_baseline": baseline,
        "health_index":      round(health_index, 3),
        "total_production":  round(y_ha * area, 1),
        "area":              area,
        "factors": {
            "temp":   round(temp_score, 3),
            "ph":     round(ph_score, 3),
            "n":      round(n_score, 3),
            "clay":   round(clay_score, 3),
            "season": round(season_match, 3),
        }
    }

def detect_disease_local(image_b64: str) -> dict:
    """Local-first CNN vision engine. Bypasses Gemini Vision to ensure stability and control."""
    req_id = f"REQ_{int(time.time())}_{random.randint(1000,9999)}"
    raw_b64 = image_b64.split(",", 1)[1] if "," in image_b64 else image_b64
    
    if not MODEL_CACHE.get("torch_loaded"):
        return {"error": "Local CNN model not loaded. Contact administrator."}

    try:
        image_data = base64.b64decode(raw_b64)
        img = Image.open(BytesIO(image_data)).convert('RGB')
        
        # Optimized preprocessing for MobileNetV2
        preprocess = transforms.Compose([
            transforms.Resize(256),
            transforms.CenterCrop(224),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
        ])
        
        img_t = preprocess(img).unsqueeze(0)
        with torch.no_grad():
            output = MODEL_CACHE["torch_model"](img_t)
            probs = torch.nn.functional.softmax(output[0], dim=0)
            conf, idx = torch.max(probs, 0)
            score = float(conf.item() * 100)
            predicted_label = DISEASE_CLASSES[idx.item()]
            
            crop = predicted_label.split("___")[0].replace("_", " ")
            disease = predicted_label.split("___")[1].replace("_", " ") if "___" in predicted_label else predicted_label
            
            # Rulebook Integration
            norm_name = normalize_disease_name(predicted_label)
            rule_key = NORMALIZED_RULEBOOK.get(norm_name, predicted_label)
            
            res = {
                "disease": predicted_label,
                "crop": crop,
                "confidence": round(score, 1),
                "engine": "Deterministic Expert System",
                "engine_label": "Deterministic Expert System",
                "low_confidence": (score < 85.0),
                "req_id": req_id,
                "analysis": f"Visual signature matches {predicted_label}."
            }
            
            return res

    except Exception as ex:
        log.error(f"Local CNN execution error: {ex}")
        return {"error": f"CNN analysis error: {str(ex)}"}

    if not MODEL_CACHE.get("crop_rec_loaded"):
        return {"error": "Unified model not loaded."}
    
    try:
        from config import DISTRICT_SOIL_FALLBACK
        dist = district_name.capitalize()
        if dist not in DISTRICT_SOIL_FALLBACK: dist = "Ludhiana"
        
        soil = DISTRICT_SOIL_FALLBACK[dist]
        
        # Heuristic weather based on season
        season = season.strip().capitalize()
        if season == "Kharif":
            t, r, h = 30, 200, 75
        elif season == "Rabi":
            t, r, h = 18, 20, 60
        else: # Summer/Zaid
            t, r, h = 35, 10, 45
            
        # Feature vector (11 features)
        feature_list = [
            soil['nitrogen'] * 50, # N
            45.0, # P
            42.0, # K
            soil['ph'], # pH
            t, t-5, t+5, # Temp avg, min, max
            r, h, # Rain, Humidity
            0, # Soil Type (Loamy)
            soil['soc'] / 10.0 # Organic Carbon
        ]
        
        features = [feature_list]
        if MODEL_CACHE.get("crop_scaler"):
            features = MODEL_CACHE["crop_scaler"].transform(features)
            
        raw_pred = MODEL_CACHE["crop_rec_model"].predict(features)[0]
        
        if MODEL_CACHE.get("crop_label_encoder"):
            crop = MODEL_CACHE["crop_label_encoder"].inverse_transform([raw_pred])[0]
        else:
            crop = str(raw_pred)
            
        return {
            "predicted_crop": crop,
            "model": "Unified Production-Ground Truth Engine",
            "confidence": 70.0,
            "input_context": {"state": state_name, "district": district_name, "season": season}
        }
    except Exception as e:
        log.error(f"Unified Production Prediction Error: {e}")
        return {"error": str(e)}
