"""
AgriPredit - PAU Fertilizer Logic Module
Implements deterministic nutrient gap calculations based on 
Punjab Agricultural University (PAU) crop uptake constants.
"""

# Nutrient requirements per 1 Ton of grain (kg/Ton)
# Based on PAU Package of Practices (provided by user)
PAU_CONSTANTS = {
    "Wheat":     {"N": 82.2, "P": 28.0, "K": 33.7},
    "Rice":      {"N": 20.0, "P": 11.0, "K": 30.0},
    "Paddy":     {"N": 20.0, "P": 11.0, "K": 30.0},
    "Mustard":   {"N": 35.0, "P": 15.0, "K": 25.0},
    "Cotton":    {"N": 100.0, "P": 32.0, "K": 38.0},  # Derived from dataset
    "Maize":     {"N": 55.0, "P": 21.0, "K": 26.0},   # Derived from dataset
    "Sugarcane": {"N": 1.5,   "P": 0.6,  "K": 1.8},    # Per Ton of cane (rough estimates)
    "Barley":    {"N": 20.0, "P": 10.0, "K": 20.0},
}

def calculate_nutrient_gap(crop_name, target_yield_tons, current_soil_npk):
    """
    Calculates the gap between crop requirements and current soil availability.
    Formula: Gap = (Target Yield * Constant) - Current Soil
    """
    constants = PAU_CONSTANTS.get(crop_name)
    if not constants:
        # Fallback to Wheat if crop not found
        constants = PAU_CONSTANTS["Wheat"]
        
    req_n = target_yield_tons * constants["N"]
    req_p = target_yield_tons * constants["P"]
    req_k = target_yield_tons * constants["K"]
    
    # Extract current soil NPK (assuming kg/acre or similar units matching constants)
    curr_n = current_soil_npk.get("N", 0)
    curr_p = current_soil_npk.get("P", 0)
    curr_k = current_soil_npk.get("K", 0)
    
    gap_n = max(0, req_n - curr_n)
    gap_p = max(0, req_p - curr_p)
    gap_k = max(0, req_k - curr_k)
    
    return {
        "technical_deficit": {"N": gap_n, "P": gap_p, "K": gap_k},
        "total_requirement": {"N": req_n, "P": req_p, "K": req_k},
        "soil_availability": {"N": curr_n, "P": curr_p, "K": curr_k}
    }

def convert_deficit_to_commercial(gap_data, efficiency=0.7):
    """
    Converts pure nutrient gaps to commercial fertilizer bags.
    Efficiency factor accounts for application loss (leaching, volatilization).
    """
    g = gap_data["technical_deficit"]
    
    # Apply efficiency factor
    needed_n = g["N"] / efficiency
    needed_p = g["P"] / efficiency
    needed_k = g["K"] / efficiency
    
    # 1. DAP (18% N, 46% P)
    # DAP is usually applied first to meet P requirement
    dap_kg = needed_p / 0.46
    
    # 2. Urea (46% N)
    # Deduct N provided by DAP
    n_from_dap = dap_kg * 0.18
    remaining_n = max(0, needed_n - n_from_dap)
    urea_kg = remaining_n / 0.46
    
    # 3. MOP (60% K)
    mop_kg = needed_k / 0.60
    
    return {
        "Urea_kg": round(urea_kg, 2),
        "DAP_kg":  round(dap_kg, 2),
        "MOP_kg":  round(mop_kg, 2),
        "Bags": {
            "Urea": round(urea_kg / 45.0, 1), # 45kg per bag
            "DAP":  round(dap_kg / 50.0, 1),  # 50kg per bag
            "MOP":  round(mop_kg / 50.0, 1)   # 50kg per bag
        }
    }
