# Global Community Mod: Iron Bastion Protocol
# Automatically available to every DarkVault player in the global library.

MOD_META = {
    "id": "iron_bastion_protocol",
    "name": "Протокол Железного Бастиона",
    "name_en": "Iron Bastion Protocol",
    "version": "1.2",
    "author": "IronForge",
    "scope": "global",
    "description": "Добавляет бронепластину Бастиона и обновляемый щит комнаты с орбитальной защитой.",
    "description_en": "Adds the Bastion Plate relic granting protective orbitals and a refreshing chamber shield.",
}


def on_register(api):
    api.add_item({
        "id": "bastion_plate",
        "name": "Броня Бастиона",
        "name_en": "Bastion Plate",
        "desc": "+1 Сердце, +1 Орбиталь, +0.8 Урон",
        "desc_en": "+1 Heart Container, +1 Orbital, +0.8 DMG",
        "type": "passive",
        "max_hp_add": 2,
        "hp_add": 2,
        "orbitals_add": 1,
        "dmg_add": 0.8,
        "color": (222, 222, 222),
        "icon": "shield",
    })


def on_player_init(player, api):
    player.holy_mantle = True
    player.mantle_broken_room = False
    if int(getattr(player, "orbitals", 0)) < 1:
        player.orbitals = 1


def on_room_enter(api, game, room, player):
    if getattr(room, "room_type", "") == "boss" or (
        getattr(room, "floor_level", 1) >= 2 and api.rand() < 0.35
    ):
        player.holy_mantle = True
        player.mantle_broken_room = False
