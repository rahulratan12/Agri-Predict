import os
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()

BASE_DIR       = Path(__file__).resolve().parent
DATA_DIR       = BASE_DIR / "data"
MODELS_DIR     = BASE_DIR / "models"
MODELS_TF_DIR  = BASE_DIR / "models_tf"

KERAS_MODEL_PATH    = MODELS_TF_DIR / "agrinet_tf_checkpoint.keras"
PYTORCH_MODEL_PATH  = MODELS_DIR    / "crop_disease_mobilenet.pth"
FEATURE_SCALER_PATH = MODELS_DIR    / "feature_scaler.pkl"
TARGET_SCALER_PATH  = MODELS_DIR    / "target_scaler.pkl"

SECRET_KEYS = {
    "GROQ":     os.getenv("GROQ_API_KEY"),
    "OWM":      os.getenv("OWM_API_KEY"),
    "GEMINI":   os.getenv("GEMINI_API_KEY"),
    "MANDI":    os.getenv("MANDI_API_KEY"),
}

OWM_KEY           = SECRET_KEYS["OWM"]
MANDI_API_KEY     = SECRET_KEYS["MANDI"]
MANDI_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070"
SEQ_LEN       = 30
WEATHER_FEATS = 5


PUNJAB_DISTRICTS = {
    "Amritsar":  {"lat": 31.634,  "lon": 74.8723},
    "Ludhiana":  {"lat": 30.901,  "lon": 75.8573},
    "Jalandhar": {"lat": 31.326,  "lon": 75.5762},
    "Patiala":   {"lat": 30.340,  "lon": 76.3869},
    "Bathinda":  {"lat": 30.211,  "lon": 74.9455},
    "Ferozepur": {"lat": 30.924,  "lon": 74.6100},
    "Mohali":    {"lat": 30.705,  "lon": 76.7179},
    "Gurdaspur": {"lat": 32.040,  "lon": 75.4068},
}

DISTRICT_SOIL_FALLBACK = {
    "Ludhiana":  {"clay": 28.5, "sand": 38.2, "nitrogen": 1.85, "ph": 7.2,  "soc": 11.2},
    "Amritsar":  {"clay": 30.1, "sand": 35.0, "nitrogen": 1.72, "ph": 7.4,  "soc": 10.8},
    "Jalandhar": {"clay": 26.8, "sand": 40.0, "nitrogen": 1.90, "ph": 7.1,  "soc": 12.0},
    "Patiala":   {"clay": 29.0, "sand": 37.5, "nitrogen": 1.78, "ph": 7.3,  "soc": 10.5},
    "Bathinda":  {"clay": 22.0, "sand": 55.0, "nitrogen": 1.20, "ph": 8.1,  "soc":  7.5},
    "Ferozepur": {"clay": 24.0, "sand": 50.0, "nitrogen": 1.35, "ph": 7.8,  "soc":  8.2},
    "Mohali":    {"clay": 27.5, "sand": 39.0, "nitrogen": 1.80, "ph": 7.0,  "soc": 11.8},
    "Gurdaspur": {"clay": 31.0, "sand": 34.0, "nitrogen": 1.95, "ph": 6.9,  "soc": 13.0},
}

CROP_YIELD_BASES = {
    "Wheat":     {"base": 4800, "temp_opt": 22, "water_need": 450,  "season": "Rabi"},
    "Rice":      {"base": 4500, "temp_opt": 28, "water_need": 1200, "season": "Kharif"},
    "Cotton":    {"base": 2400, "temp_opt": 32, "water_need": 700,  "season": "Kharif"},
    "Sugarcane": {"base": 80000, "temp_opt": 30, "water_need": 2000, "season": "Kharif"},
    "Barley":    {"base": 3500, "temp_opt": 20, "water_need": 350,  "season": "Rabi"},
    "Bajra":     {"base": 2800, "temp_opt": 35, "water_need": 250,  "season": "Kharif"},
    "Potato":    {"base": 25000, "temp_opt": 18, "water_need": 500,  "season": "Rabi"},
    "Mustard":   {"base": 1800, "temp_opt": 20, "water_need": 300,  "season": "Rabi"},
    "Groundnut": {"base": 2200, "temp_opt": 27, "water_need": 500,  "season": "Kharif"},
    "Sunflower": {"base": 2000, "temp_opt": 25, "water_need": 450,  "season": "Rabi"},
    "Soybean":   {"base": 2100, "temp_opt": 26, "water_need": 550,  "season": "Kharif"},
    "Gram":      {"base": 1500, "temp_opt": 22, "water_need": 250,  "season": "Rabi"},
    "Moong":     {"base": 1100, "temp_opt": 30, "water_need": 300,  "season": "Zaid"},
    "Masoor":    {"base": 1200, "temp_opt": 22, "water_need": 250,  "season": "Rabi"},
}