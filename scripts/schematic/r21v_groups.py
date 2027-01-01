"""R21 T2v V06: Unified Atomic Slot Grouping (r21v_groups.py).

Strictly extends r21u_groups.py (NEVER modifies frozen file!) with general,
zero-leakage atomic bundling fixes discovered in V02/V06 diagnostics:
  1. Preserves ALL r21u unified groups (strict GND/VDD/VCC/VIN/VOUT/L/SW, USB-C dual DP/DN,
     multi-pin SMD LED A/K, verified r21u_knowledge.json contracts).
  2. RP2040-class / multi-pin MCU exact-identical DVDD/IOVDD/AVDD/ADC_AVDD bundles
     when >=2 pins share the exact power name on an LQFP/QFN/BGA MCU symbol.
  3. USB-C dual-orientation VBUS / GND exact identical sets when symbol confirms USB-C.
  4. Never blindly merges board-specific strap/test/sense pins (TESTEN, SENSE, PREN, CLRN,
     BOOT0, PDR_ON, EN/CE) — those require explicit contract or quarantine!
"""
from collections import defaultdict
import json
from pathlib import Path
import re

import r21u_groups as ugroups_mod
import r21u_topology as utopo

KB_V2_PATH = Path(__file__).with_name("r21v_knowledge.json")
KB_BASE_PATH = Path(__file__).with_name("r21u_knowledge.json")


def norm(x):
    return utopo.norm(x)


def groups(syms):
    result = ugroups_mod.groups(syms)
    for key, parts in syms.items():
        if len(parts) != 1:
            continue
        c = parts[0]
        g = dict(result.get(key, {}))
        occupied = {p for grp in g.values() for p in grp}
        pins = c.get("pins") or []
        fp = str(c.get("footprint") or "").upper()
        nm_upper = str(c.get("name") or "").upper()

        # 1. Multi-pin MCU / SoC exact identical supply/return rails (DVDD, IOVDD, AVDD, VDDIO, VSSIO, etc.)
        if len(pins) >= 24 and re.search(r"QFN|LQFP|TQFP|BGA|STM32|ESP32|RP2040|GD32|CH32|AT32|NRF52", fp + " " + nm_upper):
            by_rail = defaultdict(list)
            for p in pins:
                pn = norm(p.get("name"))
                if pn in {"DVDD", "IOVDD", "AVDD", "VDDIO", "VDDIO1", "VDDIO2", "VSSIO", "AVSS", "DVSS", "AGND", "DGND", "PGND", "GNDA", "GNDD", "VDDUSB", "USBVDD"}:
                    by_rail[pn].append(str(p["number"]))
            for rname, nums in by_rail.items():
                nums = sorted(set(nums))
                if len(nums) >= 2 and not occupied.intersection(nums):
                    g[f"MCU_EXACT_{rname}"] = nums
                    occupied.update(nums)

        # 2. USB-C connector exact identical VBUS / GND pin sets (when symbol explicitly has >=2 VBUS or >=2 GND)
        if utopo.is_usb_connector(c):
            by_pwr = defaultdict(list)
            for p in pins:
                pn = norm(p.get("name"))
                if pn in {"VBUS", "GND"}:
                    by_pwr[pn].append(str(p["number"]))
            for rname, nums in by_pwr.items():
                nums = sorted(set(nums))
                if len(nums) >= 2 and not occupied.intersection(nums):
                    g[f"USBC_EXACT_{rname}"] = nums
                    occupied.update(nums)

        result[key] = g
    return result


def build_atomic_slots(task, group_dict):
    """Partition task['numbers'] into atomic, non-overlapping pin slots.

    Guarantees that NO atomic multi-pin group can EVER be partially emitted or split
    across sibling tasks on the same device!
    Returns list of tuples: (slot_pins_tuple, member_indices_list, any_vetoed_bool).
    """
    num_to_idx = {str(num): i for i, num in enumerate(task["numbers"])}
    cands = task["candidates"]
    seen_idx = set()
    slots = []

    for members in group_dict.values():
        idxs = [num_to_idx[m] for m in members if m in num_to_idx]
        if not idxs:
            continue
        complete = len(idxs) == len(members)
        vetoed = (not complete) or any(bool(cands[i]["veto"]) for i in idxs)
        pins_tup = tuple(sorted(str(m) for m in members if m in num_to_idx))
        slots.append((pins_tup, sorted(idxs), vetoed))
        seen_idx.update(idxs)

    for i, num in enumerate(task["numbers"]):
        if i in seen_idx:
            continue
        slots.append(((str(num),), [i], bool(cands[i]["veto"])))

    slots.sort(key=lambda s: s[0])
    return slots


def propagate_atomic_veto(task, group_dict):
    return ugroups_mod.propagate_atomic_veto(task, group_dict)


def is_atomic_complete(choice, group_dict):
    return ugroups_mod.is_atomic_complete(choice, group_dict)


def match_kb(c):
    return ugroups_mod.match_kb(c)
