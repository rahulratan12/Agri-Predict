from flask import Flask, request, jsonify
from flask_cors import CORS
from ml_engine import load_models
from routes import register_routes
from logger import log
import threading

app = Flask(__name__)
CORS(app, resources={r"/*": {"origins": "*"}}, supports_credentials=True)

@app.before_request
def log_request_info():
    if request.path != '/favicon.ico':
        log.info(f"GET {request.method} {request.path} from {request.remote_addr}")

register_routes(app)

# This ping endpoint is registered directly on the app (not the blueprint)
# so it is ALWAYS available, even if model loading is still in progress.
@app.route("/api/ping")
def health_check():
    return jsonify({"status": "ok"})

if __name__ == "__main__":
    # Load models in a background thread so the server starts immediately.
    # The /api/ping endpoint will respond right away, making the frontend
    # show "Connected" while heavier ML models finish loading.
    t = threading.Thread(target=load_models, daemon=True)
    t.start()
    log.info("Server starting on port 5001 (models loading in background)...")
    app.run(host="0.0.0.0", port=5001, debug=False)
