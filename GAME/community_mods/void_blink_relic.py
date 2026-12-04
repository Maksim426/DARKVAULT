# Global Community Mod: Void Blink Relic
# Automatically available to every DarkVault player in the global library.

MOD_META = {
    "id": "void_blink_relic",
    "name": "Реликвия Шага Пустоты",
    "name_en": "Void Blink Relic",
    "version": "1.1",
    "author": "RiftWalker",
    "scope": "global",
    "description": "Добавляет реликвию «Ядро Скачка», ускоряет рывок и прыжок с ударным импульсом, дарует уклонение и Чёрное сердце за ярус.",
    "description_en": "Adds 'Blink Core' relic, slashes dash/jump cooldowns, unlocks dash-strike, dodge chance & Black Heart per floor.",
}


def on_register(api):
    api.add_item({
        "id": "void_step_core",
        "name": "Ядро Скачка",
        "name_en": "Void Step Core",
        "desc": "+0.55 Скорость, быстрый рывок и +1 Чёрное сердце",
        "desc_en": "+0.55 SPD, faster dash & +1 Black Heart",
        "type": "passive",
        "speed_add": 0.55,
        "black_add": 2,
        "dmg_add": 0.6,
        "color": (196, 196, 196),
        "icon": "cloak",
    })


def on_player_init(player, api):
    player.speed = min(6.6, player.speed + 0.35)
    player.dash_max_cd = max(32.0, float(getattr(player, "dash_max_cd", 95.0)) * 0.65)
    player.jump_max_cd = max(44.0, float(getattr(player, "jump_max_cd", 120.0)) * 0.72)
    player.has_dash_strike = True
    player.dodge_chance = min(0.45, float(getattr(player, "dodge_chance", 0.0)) + 0.15)


def on_new_floor(player, floor_num, api):
    player.black_hp += 2
    api.log(f"Void Blink: Floor {floor_num} granted +1 Black Heart")
