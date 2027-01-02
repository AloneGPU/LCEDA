"""R21 T2y Y04: General Composable Natural-Language Hardware Requirement Parser.

NO hardcoded board templates, NO project-name/sample-ID/designator routing!
Parses arbitrary Chinese/English hardware design briefs into structured JSON:
  - evidence_spans : verbatim quotes from the input brief supporting each extracted requirement
  - functional_blocks : composable block specs (input_protection, buck_reg, ldo_reg, usb_c_sink,
      mcu_stm32, mcu_esp32, xtal_8mhz, reset_btn, boot0_safe, swd_hdr, rs485_txrx, can_txrx,
      i2c_sensor_sht30, i2c_sensor_ina226, i2c_pullup, uart_bridge_ch340c, lipo_charger_tp4056,
      lipo_prot_dw01a, adc_vbat_divider, nmos_load_switch, relay_driver_uln2803, led_pwr_ind)
  - power_domains : parsed rail topology (nominal input -> intermediate -> logic rails)
  - interfaces : direction & bus contracts
  - load_budget : explicit currents mentioned in text, or `unknown` (NEVER invented!)
  - mandatory_conditions : explicit numeric requirements parsed from text (voltage, current, freq, R, C)
  - unknowns : missing critical engineering specifications requiring user confirmation
"""
import hashlib
import re
from typing import Any, Dict, List, Optional


def _find_spans(text: str, patterns: List[str]) -> List[Dict[str, Any]]:
    spans = []
    for pat in patterns:
        for m in re.finditer(pat, text, re.I):
            spans.append({"pattern": pat, "start": m.start(), "end": m.end(), "quote": m.group(0)})
    return spans


def parse_voltage_chain(text: str) -> List[Dict[str, Any]]:
    """Extract explicit voltage conversion chains like '24V→5V/3.3V', '12V转3.3V', 'USB-C 5V供电'."""
    rails = []
    # Match conversion expressions like "24V→5V→3.3V", "24V->5V/3.3V", "12V降压至3.3V", "5V转3.3V"
    for m in re.finditer(r"(\d+(?:\.\d+)?)\s*V\s*(?:→|->|转|降压至|稳压输出|输出)\s*(\d+(?:\.\d+)?)\s*V(?:\s*[/、,，→\-]+\s*(\d+(?:\.\d+)?)\s*V)?", text, re.I):
        vals = [float(x) for x in m.groups() if x]
        rails.append({"kind": "conversion_chain", "voltages": vals, "quote": m.group(0), "span": [m.start(), m.end()]})
    if not rails:
        vs = sorted({float(m.group(1)) for m in re.finditer(r"(\d+(?:\.\d+)?)\s*V\b", text, re.I) if 0.8 <= float(m.group(1)) <= 60.0}, reverse=True)
        if vs:
            rails.append({"kind": "mentioned_rails", "voltages": vs, "quote": ", ".join(f"{v:g}V" for v in vs), "span": [0, 0]})
    return rails


def parse_explicit_currents(text: str) -> List[Dict[str, Any]]:
    out = []
    for m in re.finditer(r"(\d+(?:\.\d+)?)\s*(m)?A\b", text):
        val = float(m.group(1)) * (1e-3 if m.group(2) == "m" else 1.0)
        out.append({"value_a": val, "quote": m.group(0), "context": text[max(0, m.start() - 12):m.end() + 12]})
    return out


def parse_nl_brief(brief: str, brief_id: str = "custom") -> Dict[str, Any]:
    """Parse an arbitrary natural-language hardware brief into a structured spec."""
    text = str(brief or "").strip()
    evidence: List[Dict[str, Any]] = []
    blocks: List[Dict[str, Any]] = []
    interfaces: List[Dict[str, Any]] = []
    mandatory: List[Dict[str, Any]] = []
    unknowns: List[Dict[str, Any]] = []

    def add_block(block_type: str, params: Dict[str, Any], pats: List[str], mandatory_flag: bool = True):
        sps = _find_spans(text, pats)
        if not sps:
            return False
        bid = f"E{len(evidence) + 1:02d}"
        evidence.append({"id": bid, "block": block_type, "quotes": [s["quote"] for s in sps[:4]], "spans": [[s["start"], s["end"]] for s in sps[:4]]})
        blocks.append({"type": block_type, "evidence_id": bid, "params": params, "mandatory": mandatory_flag})
        return True

    # 1. Voltage & power domain extraction
    v_chains = parse_voltage_chain(text)
    all_v = sorted({v for ch in v_chains for v in ch["voltages"]}, reverse=True)
    input_v = all_v[0] if all_v else None
    logic_v = 3.3 if 3.3 in all_v else (min(all_v) if all_v else None)
    if input_v is None:
        unknowns.append({"item": "input_voltage", "reason": "需求未明确输入供电电压范围", "question": "请指定输入电压范围（最小/标称/最大 V）"})
    if logic_v is None:
        unknowns.append({"item": "logic_voltage", "reason": "需求未明确逻辑电平/主供电轨", "question": "请指定主逻辑电源电压（如 3.3V 或 5V）"})

    currents = parse_explicit_currents(text)
    load_currents = [c for c in currents if not re.search(r"充电|charge|PROG", c["context"], re.I)]
    charge_currents = [c for c in currents if re.search(r"充电|charge|PROG", c["context"], re.I)]
    load_budget = {
        "explicit_currents_in_brief": currents,
        "system_load_current_a": None,  # NEVER invent if not explicitly stated!
        "status": "specified" if load_currents else "unknown_needs_confirm",
    }
    if not load_currents:
        unknowns.append({"item": "system_load_current", "reason": "需求未明确整板最大持续负载电流", "question": "请提供各供电轨最大负载电流（用于 LDO/Buck 热耗与电感饱和电流核定）"})

    # 2. Composable power & protection blocks
    has_usb_c = add_block(
        "usb_c_sink",
        {"rd_ohm": 5100.0, "cc_count": 2},
        [r"USB[- ]?Type[- ]?C", r"Type[- ]?C", r"USB[- ]?C", r"CC1\s*/\s*CC2", r"5\.1\s*k"],
    )
    if has_usb_c and input_v is None:
        input_v = 5.0

    # Input TVS / reverse polarity protection
    tvs_v = None
    m_tvs = re.search(r"SMBJ(\d+)A", text, re.I)
    if m_tvs:
        tvs_v = float(m_tvs.group(1))
    add_block(
        "input_protection",
        {"input_v": input_v or 12.0, "tvs_vrwm_v": tvs_v, "reverse_diode": bool(re.search(r"防反接|SS34|肖特基", text, re.I)), "tvs": bool(re.search(r"TVS|SMBJ|浪涌|ESD", text, re.I))},
        [r"TVS", r"SMBJ\d+A", r"防反接", r"SS34", r"输入保护"],
    )

    # Buck converter detection (high input >= 9V to 5V or 3.3V, or explicit Buck/TPS5430)
    if re.search(r"TPS5430|Buck|降压|DC[- ]?DC", text, re.I) or (input_v is not None and input_v >= 9.0 and logic_v is not None and logic_v <= 5.0):
        buck_out = 5.0 if (5.0 in all_v and input_v and input_v > 5.5) else (logic_v or 3.3)
        add_block(
            "buck_reg",
            {"vin_v": input_v or 12.0, "vout_v": buck_out, "topology": "buck_tps5430"},
            [r"TPS5430\w*", r"Buck", r"降压", r"DC[- ]?DC", r"(\d+)\s*V\s*(?:→|->|转)\s*(?:5|3\.3)\s*V"],
        )

    # LDO detection (5V->3.3V or explicit LDO/AMS1117/LM1117)
    if re.search(r"AMS1117|LM1117|LDO|稳压|低压差", text, re.I) or (5.0 in all_v and 3.3 in all_v) or (has_usb_c and (logic_v == 3.3 or logic_v is None)):
        ldo_vin = 5.0 if 5.0 in all_v or has_usb_c else (4.2 if re.search(r"锂电|Li[- ]?(?:Ion|Po)|18650|单节", text, re.I) else (input_v or 5.0))
        add_block(
            "ldo_reg",
            {"vin_v": ldo_vin, "vout_v": 3.3},
            [r"AMS1117[- ]?3\.3", r"LM1117S?[- ]?3\.3", r"LDO", r"稳压", r"低压差", r"3\.3\s*V"],
        )

    # Li-ion Charger & Protection
    chg_a = charge_currents[0]["value_a"] if charge_currents else None
    if re.search(r"TP4056|锂电.*充|充电管理|单节锂电", text, re.I):
        if chg_a is None:
            unknowns.append({"item": "charge_current", "reason": "未指定锂电池充电电流（默认按安全 1A 核算 PROG=1.2kΩ 仍需确认电池容量 >=1000mAh）", "question": "请确认电池容量及最大允许充电电流（mA）"})
        add_block(
            "lipo_charger_tp4056",
            {"charge_current_a": chg_a if chg_a is not None else 1.0, "charge_current_explicit": chg_a is not None},
            [r"TP4056", r"锂电.*充", r"充电", r"PROG"],
        )
    if re.search(r"DW01A?|FS8205A?|过充|过放|电池保护|锂电保护", text, re.I):
        add_block(
            "lipo_prot_dw01a",
            {"cell_count": 1},
            [r"DW01A?", r"FS8205A?", r"电池保护", r"过充|过放", r"锂电.*保护"],
        )

    # 3. MCU Core blocks
    if re.search(r"STM32F103", text, re.I):
        add_block("mcu_stm32", {"part": "STM32F103C8T6", "vdd_v": 3.3}, [r"STM32F103\w*"])
        # Default essential STM32 support blocks if not explicitly forbidden
        if not add_block("xtal_8mhz", {"freq_hz": 8e6}, [r"8\s*MHz", r"晶振", r"crystal"]):
            unknowns.append({"item": "clock_source", "reason": "STM32 需求未指明外部晶振还是内部 HSI", "question": "是否需要外部 8MHz 晶振（CAN/USB 通讯通常必需）？"})
        add_block("reset_btn", {"rail_v": 3.3}, [r"NRST", r"复位", r"reset"])
        add_block("boot0_safe", {}, [r"BOOT0", r"启动"])
        add_block("swd_hdr", {}, [r"SWD", r"调试", r"下载"])
    if re.search(r"ESP32[- ]?WROOM|ESP32[- ]?S3|\bESP32\b", text, re.I):
        add_block("mcu_esp32", {"part": "ESP32-WROOM-32E-N4", "vdd_v": 3.3}, [r"ESP32[- ]?WROOM[- ]?32E\w*", r"ESP32[- ]?S3", r"\bESP32\b"])
        add_block("esp32_en_boot", {"rail_v": 3.3}, [r"\bEN\b", r"IO0", r"复位", r"启动", r"按键", r"下载"])

    # 4. Communication & Interface blocks
    if re.search(r"\bCAN\b|SN65HVD230|TJA1050", text, re.I):
        add_block("can_txrx", {"rail_v": 3.3, "term_ohm": 120.0}, [r"\bCAN\b", r"SN65HVD230\w*", r"TJA1050", r"120\s*Ω"])
        interfaces.append({"bus": "CAN", "direction": "bidirectional_diff", "signals": ["CAN_H", "CAN_L", "CAN_TX", "CAN_RX"]})
    if re.search(r"RS[- ]?485|SP3485|MAX3485|MAX485", text, re.I):
        add_block("rs485_txrx", {"rail_v": 3.3, "term_ohm": 120.0}, [r"RS[- ]?485", r"SP3485\w*", r"MAX3485"])
        interfaces.append({"bus": "RS485", "direction": "half_duplex_diff", "signals": ["RS485_A", "RS485_B", "UART_TX", "UART_RX", "RS485_DIR"]})
    if re.search(r"CH340C?|USB[- ]?转?串口|USB[- ]?UART", text, re.I):
        add_block("uart_bridge_ch340c", {"rail_v": 3.3}, [r"CH340C?", r"USB[- ]?(?:转?串口|UART)", r"UART\s*调试"])
        interfaces.append({"bus": "UART_DEBUG", "direction": "tx_rx_cross", "signals": ["USB_DP", "USB_DN", "UART_TX", "UART_RX"]})

    # 5. Sensors, Drivers & Analog blocks
    has_sht30 = add_block("i2c_sensor_sht30", {"rail_v": 3.3}, [r"SHT3\d", r"温湿度", r"BME280"])
    has_ina226 = add_block("i2c_sensor_ina226", {"shunt_ohm": 0.01, "rail_v": 3.3}, [r"INA226\w*", r"电流采样", r"10\s*mΩ"])
    if has_sht30 or has_ina226 or re.search(r"\bI2C\b|SDA|SCL", text, re.I):
        add_block("i2c_pullup", {"rail_v": 3.3, "pullup_ohm": 4700.0}, [r"\bI2C\b", r"4\.7\s*k", r"上拉", r"SHT3\d", r"INA226", r"温湿度"])
        interfaces.append({"bus": "I2C", "direction": "open_drain_bidir", "signals": ["I2C_SDA", "I2C_SCL"]})

    if re.search(r"分压.*采样|ADC.*分压|电池.*监测|VBAT.*采样|电压采样", text, re.I):
        add_block("adc_vbat_divider", {"r_top_ohm": 100000.0, "r_bot_ohm": 100000.0}, [r"分压.*采样", r"ADC.*(?:分压|采样)", r"电池.*监测", r"100\s*k"])
    if re.search(r"NMOS|AO3400|负载开关|MOS.*开关", text, re.I):
        add_block("nmos_load_switch", {"gate_pd_ohm": 100000.0}, [r"NMOS", r"AO3400A?", r"负载开关", r"栅极下拉"])
    if re.search(r"继电器|ULN2803|TQ2", text, re.I):
        add_block("relay_driver_uln2803", {"coil_v": input_v or 24.0}, [r"继电器", r"ULN2803\w*", r"TQ2[- ]?24V"])
    if re.search(r"LED|指示灯", text, re.I):
        add_block("led_pwr_ind", {"rail_v": 3.3}, [r"LED", r"指示灯"])

    # Mandatory conditions summary
    if input_v is not None:
        mandatory.append({"key": "input_rail_v", "value": input_v, "unit": "V"})
    if logic_v is not None:
        mandatory.append({"key": "logic_rail_v", "value": logic_v, "unit": "V"})
    for c in charge_currents:
        mandatory.append({"key": "charge_current_a", "value": c["value_a"], "unit": "A", "quote": c["quote"]})

    # Always flag environmental / mechanical / firmware unknowns not specified in short brief
    if not re.search(r"环境温度|工作温度|℃|°C", text):
        unknowns.append({"item": "ambient_temp_range", "reason": "未指定工作环境温度范围", "question": "商用 0–70℃ 还是工业 -40–85℃？"})

    return {
        "brief_id": brief_id,
        "brief_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "brief_text": text,
        "evidence_spans": evidence,
        "functional_blocks": blocks,
        "power_domains": {
            "chains": v_chains,
            "all_rails_v": all_v,
            "input_v": input_v,
            "logic_v": logic_v,
        },
        "interfaces": interfaces,
        "load_budget": load_budget,
        "mandatory_conditions": mandatory,
        "unknowns": unknowns,
        "parser_mode": "general_composable_no_board_template",
    }
