# Global Community Mod: Eclipse Resonance Overdrive
# Automatically available to every DarkVault player in the global library.

MOD_META = {
    "id": "eclipse_resonance_overdrive",
    "name": "Перегрузка Затмения",
    "name_en": "Eclipse Resonance Overdrive",
    "version": "1.0",
    "author": "DarkVault Global",
    "scope": "global",
    "description": "Добавляет реликвию «Призма Затмения», ускоряет набор Резонанса Фонаря и даёт всплеск урона при входе к боссу.",
    "description_en": "Adds the 'Eclipse Prism' relic, accelerates Lantern Resonance charging, and boosts damage on boss room entry.",
}


def on_register(api):
    api.add_item({
        "id": "eclipse_prism",
        "name": "Призма Затмения",
        "name_en": "Eclipse Prism",
        "desc": "+1.2 Урон, +0.25 Скорость, ускоренный заряд Резонанса",
        "desc_en": "+1.2 DMG, +0.25 Speed, faster Resonance charge",
        "type": "passive",
        "dmg_add": 1.2,
        "speed_add": 0.25,
        "range_add": 45,
        "color": (244, 244, 244),
        "icon": "star",
    })


def on_player_init(player, api):
    player.resonance_gain_mult = max(float(getattr(player, "resonance_gain_mult", 1.0)), 1.45)
    player.damage += 0.45


def on_room_enter(player, room, api):
    if getattr(room, "room_type", "") == "boss" and not getattr(room, "cleared", False):
        player.lantern_fuel = min(1.0, float(getattr(player, "lantern_fuel", 1.0)) + 0.35)
        player.speed = min(7.2, player.speed + 0.15)
        api.log("Eclipse Overdrive: boss surge active")
