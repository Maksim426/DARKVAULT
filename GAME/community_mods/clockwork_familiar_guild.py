# Global Community Mod: Clockwork Familiar Guild
# Automatically available to every DarkVault player in the global library.

MOD_META = {
    "id": "clockwork_familiar_guild",
    "name": "Гильдия Часовых Стражей",
    "name_en": "Clockwork Familiar Guild",
    "version": "1.0",
    "author": "Gearwright",
    "scope": "global",
    "description": "Добавляет реликвию «Латунный Маятник», дарует орбитальных стражей, ускоряет стрельбу и выдаёт ключ на каждом ярусе.",
    "description_en": "Adds the 'Brass Pendulum' relic, grants orbital guardians, boosts fire rate, and supplies +1 key per floor.",
}


def on_register(api):
    api.add_item({
        "id": "brass_pendulum",
        "name": "Латунный Маятник",
        "name_en": "Brass Pendulum",
        "desc": "+Скорострельность, +1 Орбиталь, +1 Ключ",
        "desc_en": "+Fire Rate, +1 Orbital, +1 Key",
        "type": "passive",
        "keys_add": 1,
        "dmg_add": 0.4,
        "color": (218, 218, 218),
        "icon": "gear",
    })


def on_player_init(player, api):
    player.orbitals = int(getattr(player, "orbitals", 0)) + 1
    player.fire_delay = max(5.0, float(getattr(player, "fire_delay", 14.0)) - 1.5)
    player.keys = int(getattr(player, "keys", 0)) + 1


def on_new_floor(player, floor_num, api):
    player.keys = int(getattr(player, "keys", 0)) + 1
    api.log(f"Clockwork Guild: Floor {floor_num} +1 key")
