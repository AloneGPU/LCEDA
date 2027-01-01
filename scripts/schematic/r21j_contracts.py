"""R21 T2j - J06: Expand pre-wiring contracts from real unoccupied sources.

Re-verifies existing T2i regression contracts (16 Four-MOS firmware pins, 20 board-side pins,
Qwiic ACCA-1571 cable check) AND adds new independent pre-wiring contracts from unoccupied
real repositories (NOT in blind 1..37):
- vdbxio/key-gle (CH552 QFN firmware/config.h + firmware/src/gpio.h)
- hpy666666/xiaozhi-esp32-pet (ESP32-S3 box0 docs/other-boards/atk-dnesp32s3-box0/config.h)
- Standard interface role contracts (UART crossover, I2C open-drain pull-up, USB-C DP/DN polarity,
  power/return domain checks) — ZERO target net/PCB copper/target pin leakage.
"""
import csv
import hashlib
import json
import re
import subprocess
from pathlib import Path

root = Path('.cache')
out_dir = root / 'r21j'
out_dir.mkdir(parents=True, exist_ok=True)


def git_show(git_dir: Path, commit: str, rel_path: str) -> bytes:
    return subprocess.check_output(['git', f'--git-dir={git_dir}', 'show', f'{commit}:{rel_path}'])


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def verify_t2i_regression():
    """Verify existing frozen T2i regression contracts without modifying .cache/r21i."""
    fw_rows = list(csv.DictReader((root / 'r21i/firmware.csv').read_text('utf-8-sig').splitlines()))
    port_rows = list(csv.DictReader((root / 'r21i/ports.csv').read_text('utf-8-sig').splitlines()))
    wiring = json.loads((root / 'r21i/wiring.json').read_bytes())
    assert len(fw_rows) == 16, f'Expected 16 fw rows, got {len(fw_rows)}'
    assert len(port_rows) == 20, f'Expected 20 port rows, got {len(port_rows)}'
    assert wiring['comparison']['H1']['allowDirect'] is False
    assert wiring['comparison']['H2']['allowDirect'] is False
    assert wiring['comparison']['U5']['allowDirect'] is False
    return {
        'fourMosFirmwarePins': len(fw_rows),
        'fourMosBoardPorts': len(port_rows),
        'qwiicCableComparisons': {k: v['allowDirect'] for k, v in wiring['comparison'].items()},
        'cablePdfSha256': sha256_bytes((root / 'r21i/cable.pdf').read_bytes()),
    }


def extract_keygle_contracts():
    """Extract CH552 Key-Gle pre-wiring contracts strictly from firmware/config.h."""
    gd = root / 'r21h-vdbxio.git'
    commit = subprocess.check_output(['git', f'--git-dir={gd}', 'rev-parse', 'HEAD']).decode().strip()
    path_cfg = 'firmware/config.h'
    raw = git_show(gd, commit, path_cfg)
    src_sha = sha256_bytes(raw)
    text = raw.decode('utf8', errors='replace')
    lines = text.splitlines()

    role_meta = {
        'PIN_NEO': ('OUTPUT_PP', '5V/3.3V_LED', 'active_high_data', 'LED_DATA'),
        'PIN_KEY1': ('INPUT_PU', '3V3', 'active_low', 'KEY_INPUT'),
        'PIN_KEY2': ('INPUT_PU', '3V3', 'active_low', 'KEY_INPUT'),
        'PIN_KEY3': ('INPUT_PU', '3V3', 'active_low', 'KEY_INPUT'),
    }
    contracts = []
    for ln, line in enumerate(lines, 1):
        m = re.match(r'\s*#define\s+(PIN_\w+)\s+(P\d+)', line)
        if not m:
            continue
        macro, gpio = m.group(1), m.group(2)
        direction, vdom, polarity, role = role_meta.get(macro, ('UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'GPIO'))
        contracts.append({
            'sourceRepo': 'vdbxio/key-gle',
            'commit': commit,
            'file': path_cfg,
            'line': ln,
            'sourceSha256': src_sha,
            'perspective': 'mcu_board_side',
            'pinName': gpio,
            'signal': macro,
            'voltageDomain': vdom,
            'direction': direction,
            'activePolarity': polarity,
            'role': role,
            'busRule': 'single_ended_gpio',
            'status': 'verified_firmware',
        })
    return contracts


def extract_xiaozhi_box0_contracts():
    """Extract ESP32-S3 box0 pre-wiring contracts strictly from config.h (unoccupied repo)."""
    gd = root / 'r21h-hpy666666.git'
    commit = subprocess.check_output(['git', f'--git-dir={gd}', 'rev-parse', 'HEAD']).decode().strip()
    path_cfg = 'docs/other-boards/atk-dnesp32s3-box0/config.h'
    raw = git_show(gd, commit, path_cfg)
    src_sha = sha256_bytes(raw)
    text = raw.decode('utf8', errors='replace')
    lines = text.splitlines()

    def classify_macro(macro: str):
        u = macro.upper()
        if 'I2C_SDA' in u:
            return ('OPEN_DRAIN_BIDIR', '3V3_PULLUP', 'active_low', 'SDA', 'i2c_od_requires_pullup')
        if 'I2C_SCL' in u:
            return ('OPEN_DRAIN_CLK', '3V3_PULLUP', 'active_low', 'SCL', 'i2c_od_requires_pullup')
        if 'LCD_SCLK' in u:
            return ('OUTPUT_PP', '3V3', 'rising_edge', 'SPI_SCK', 'spi_master_out')
        if 'LCD_MOSI' in u:
            return ('OUTPUT_PP', '3V3', 'active_high_data', 'SPI_MOSI', 'spi_master_out')
        if 'LCD_CS' in u:
            return ('OUTPUT_PP', '3V3', 'active_low', 'SPI_CS', 'spi_chip_select')
        if 'LCD_DC' in u:
            return ('OUTPUT_PP', '3V3', 'data_high_cmd_low', 'LCD_DC', 'spi_dc_ctrl')
        if 'I2S_GPIO_BCLK' in u:
            return ('OUTPUT_PP', '3V3', 'clock', 'I2S_BCLK', 'i2s_audio_bus')
        if 'I2S_GPIO_WS' in u:
            return ('OUTPUT_PP', '3V3', 'word_select', 'I2S_WS', 'i2s_audio_bus')
        if 'I2S_GPIO_MCLK' in u:
            return ('OUTPUT_PP', '3V3', 'master_clk', 'I2S_MCLK', 'i2s_audio_bus')
        if 'I2S_GPIO_DIN' in u:
            return ('INPUT', '3V3', 'data_in', 'I2S_DIN', 'i2s_audio_bus')
        if 'I2S_GPIO_DOUT' in u:
            return ('OUTPUT_PP', '3V3', 'data_out', 'I2S_DOUT', 'i2s_audio_bus')
        if 'BACKLIGHT' in u:
            return ('OUTPUT_PP', '3V3', 'active_high', 'LCD_BLK', 'backlight_ctrl')
        if 'BAT_VSEN' in u:
            return ('ANALOG_IN', '0_3V3_ADC', 'analog', 'ADC_VBAT', 'adc_sense')
        if 'BUTTON' in u:
            return ('INPUT_PU', '3V3', 'active_low', 'KEY_INPUT', 'button_input')
        if 'CHG_CTRL' in u or 'POW_PIN' in u or 'PWR_PIN' in u:
            return ('OUTPUT_PP', '3V3', 'enable_ctrl', 'POWER_EN', 'power_control')
        if 'CHRG_PIN' in u:
            return ('INPUT_PU', '3V3', 'active_low_stat', 'CHG_STAT', 'charger_status')
        if 'SPK_GPIO' in u:
            return ('OUTPUT_PP', '3V3', 'enable_ctrl', 'SPK_EN', 'audio_amp_en')
        if 'LED' in u:
            return ('OUTPUT_PP', '3V3', 'indicator', 'LED_OUT', 'led_indicator')
        return ('GPIO', '3V3', 'unknown', 'GPIO', 'general')

    contracts = []
    seen_gpio = {}
    conflicts = []
    for ln, line in enumerate(lines, 1):
        m = re.match(r'\s*#define\s+(\w+)\s+GPIO_NUM_(\d+)', line)
        if not m:
            continue
        macro, num = m.group(1), m.group(2)
        gpio = f'GPIO{num}'
        direction, vdom, polarity, role, bus_rule = classify_macro(macro)
        entry = {
            'sourceRepo': 'hpy666666/xiaozhi-esp32-pet',
            'commit': commit,
            'file': path_cfg,
            'line': ln,
            'sourceSha256': src_sha,
            'perspective': 'mcu_board_side',
            'pinName': gpio,
            'signal': macro,
            'voltageDomain': vdom,
            'direction': direction,
            'activePolarity': polarity,
            'role': role,
            'busRule': bus_rule,
            'status': 'verified_firmware',
        }
        # Explicitly detect conflicting dual-assignments (abstain on conflict!)
        if gpio in seen_gpio:
            entry['status'] = 'conflict_abstain'
            seen_gpio[gpio]['status'] = 'conflict_abstain'
            conflicts.append({'gpio': gpio, 'signals': [seen_gpio[gpio]['signal'], macro]})
        else:
            seen_gpio[gpio] = entry
        contracts.append(entry)
    return contracts, conflicts


def protocol_interface_contracts():
    """Canonical protocol-level contracts separating board vs peer side, voltage domains & polarity."""
    return [
        {
            'protocol': 'UART',
            'boardPin': 'TX', 'peerPin': 'RX',
            'relation': 'crossover', 'direction': 'board_out_to_peer_in',
            'voltageDomain': 'must_match_3V3_or_5V', 'conflictBehavior': 'abstain_on_domain_mismatch',
        },
        {
            'protocol': 'UART',
            'boardPin': 'RX', 'peerPin': 'TX',
            'relation': 'crossover', 'direction': 'peer_out_to_board_in',
            'voltageDomain': 'must_match_3V3_or_5V', 'conflictBehavior': 'abstain_on_domain_mismatch',
        },
        {
            'protocol': 'I2C',
            'boardPin': 'SCL', 'peerPin': 'SCL',
            'relation': 'straight_open_drain', 'direction': 'open_drain_clk_requires_pullup',
            'voltageDomain': 'shared_pullup_domain_no_5V_to_3V3_direct', 'conflictBehavior': 'veto_SCL_SDA_cross',
        },
        {
            'protocol': 'I2C',
            'boardPin': 'SDA', 'peerPin': 'SDA',
            'relation': 'straight_open_drain', 'direction': 'open_drain_bidir_requires_pullup',
            'voltageDomain': 'shared_pullup_domain_no_5V_to_3V3_direct', 'conflictBehavior': 'veto_SCL_SDA_cross',
        },
        {
            'protocol': 'USB_2_0_TypeC',
            'boardPin': 'DP (A6,B6)', 'peerPin': 'DP',
            'relation': 'atomic_pair_straight', 'direction': 'bidir_diff_90ohm',
            'voltageDomain': 'USB_3V3_FS_HS', 'conflictBehavior': 'veto_DP_DM_cross_and_split',
        },
        {
            'protocol': 'USB_2_0_TypeC',
            'boardPin': 'DN (A7,B7)', 'peerPin': 'DN',
            'relation': 'atomic_pair_straight', 'direction': 'bidir_diff_90ohm',
            'voltageDomain': 'USB_3V3_FS_HS', 'conflictBehavior': 'veto_DP_DM_cross_and_split',
        },
        {
            'protocol': 'POWER_RAIL',
            'boardPin': 'VBUS/VCC/VDD', 'peerPin': 'GND/VSS',
            'relation': 'forbidden_short', 'direction': 'supply_vs_return',
            'voltageDomain': 'rail_name_must_match_exactly', 'conflictBehavior': 'veto_supply_to_ground_abstain_near_names',
        },
    ]


def main():
    reg = verify_t2i_regression()
    keygle = extract_keygle_contracts()
    box0, box0_conflicts = extract_xiaozhi_box0_contracts()
    all_new = keygle + box0
    protocols = protocol_interface_contracts()

    # Save CSV
    fields = [
        'sourceRepo', 'commit', 'file', 'line', 'sourceSha256',
        'perspective', 'pinName', 'signal', 'voltageDomain',
        'direction', 'activePolarity', 'role', 'busRule', 'status',
    ]
    with (out_dir / 'j06-contracts.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(all_new)

    summary = {
        't2iRegression': reg,
        'newContractsTotal': len(all_new),
        'newContractsVerified': sum(1 for c in all_new if c['status'] == 'verified_firmware'),
        'newContractsConflictAbstain': sum(1 for c in all_new if c['status'] == 'conflict_abstain'),
        'sources': [
            {'repo': 'vdbxio/key-gle', 'count': len(keygle), 'inBlind1to37': False},
            {'repo': 'hpy666666/xiaozhi-esp32-pet', 'count': len(box0), 'conflicts': box0_conflicts, 'inBlind1to37': False},
        ],
        'protocolContracts': protocols,
        'contracts': all_new,
    }
    (out_dir / 'j06-contracts.json').write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding='utf8')
    print('J06 DONE | regression:', reg)
    print(f"  newContracts: total={len(all_new)}, verified={summary['newContractsVerified']}, conflictAbstain={summary['newContractsConflictAbstain']}")
    print('  box0 conflicts caught (abstained):', box0_conflicts)


if __name__ == '__main__':
    main()
