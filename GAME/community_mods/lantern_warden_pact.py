# Global Community Mod: Lantern Warden Pact
# Automatically available to every DarkVault player in the global library.

MOD_META = {
    "id": "lantern_warden_pact",
    "name": "Пакт Хранителя Фонаря",
    "name_en": "Lantern Warden Pact",
    "version": "1.2",
    "author": "DarkVault Global",
    "scope": "global",
    "description": "Расширяет конус света фонаря, добавляет реликвию «Сердце Фонаря» и подпитывает пламя при зачистке комнат.",
    "description_en": "Expands the lantern cone, adds the 'Lantern Heart' relic, and restores lantern fuel on room clears.",
}


def on_register(api):
    api.add_item({
        "id": "lantern_heart",
        "name": "Сердце Фонаря",
        "name_en": "Lantern Heart",
        "desc": "+0.9 Урон, +1 Сердце души, усиленный свет фонаря",
        "desc_en": "+0.9 DMG, +1 Soul Heart, wider lantern cone",
        "type": "passive",
        "dmg_add": 0.9,
        "soul_add": 2,
        "range_add": 40,
        "color": (246, 246, 246),
        "icon": "halo",
    })


def on_player_init(player, api):
    player.lantern_bonus = max(float(getattr(player, "lantern_bonus", 1.0)), 1.32)
    player.lantern_fuel = 1.0
    player.soul_hp += 2


def on_room_clear(player, room, api):
    fuel = float(getattr(player, "lantern_fuel", 1.0))
    player.lantern_fuel = min(1.0, fuel + 0.16)
    if api.rand() < 0.25:
        room.spawn_pickup(room.center_x - 28, room.center_y + 24, "coin")
