# Global Community Mod: Alchemist Loot Forge
# Automatically available to every DarkVault player in the global library.

MOD_META = {
    "id": "alchemist_loot_forge",
    "name": "Кузница Алхимика",
    "name_en": "Alchemist Loot Forge",
    "version": "1.2",
    "author": "GoldAlchemist",
    "scope": "global",
    "description": "Добавляет реликвию «Тигель Алхимика», повышает удачу и превращает зачищенные комнаты в источник монет, ключей, бомб и сердец.",
    "description_en": "Adds 'Alchemist Crucible' relic, boosts luck, and transmutes cleared rooms into coins, keys, bombs, and hearts.",
}


def on_register(api):
    api.add_item({
        "id": "alchemist_crucible",
        "name": "Тигель Алхимика",
        "name_en": "Alchemist Crucible",
        "desc": "+3 Удача, +5 Монет, +2 Ключа, +2 Бомбы",
        "desc_en": "+3 Luck, +5 Coins, +2 Keys, +2 Bombs",
        "type": "passive",
        "luck_add": 3,
        "coins_add": 5,
        "keys_add": 2,
        "bombs_add": 2,
        "color": (238, 238, 238),
        "icon": "gem",
    })


def on_player_init(player, api):
    player.luck += 2
    player.coins += 5
    player.bombs += 2
    player.keys += 2


def on_room_clear(player, room, api):
    roll = api.rand()
    if roll < 0.35:
        room.spawn_pickup(room.center_x + 26, room.center_y + 20, "coin")
    elif roll < 0.52:
        room.spawn_pickup(room.center_x + 26, room.center_y + 20, "key")
    elif roll < 0.68:
        room.spawn_pickup(room.center_x + 26, room.center_y + 20, "bomb")
    elif roll < 0.80:
        room.spawn_pickup(room.center_x + 26, room.center_y + 20, "heart")


def on_new_floor(player, floor_num, api):
    player.coins += 3
    api.log(f"Alchemist Forge: Floor {floor_num} +3 coins")
