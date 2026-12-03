import atexit
import math
import os
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

if "XDG_DATA_HOME" not in os.environ:
    _TEST_XDG_DIR = tempfile.mkdtemp(prefix="dv_input_xdg_")
    os.environ["XDG_DATA_HOME"] = _TEST_XDG_DIR
    atexit.register(lambda d=_TEST_XDG_DIR: shutil.rmtree(d, ignore_errors=True))

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from tests.test_overhaul import _IsolatedDataMixin, _ensure_full_pygame_stub  # noqa: E402

_ensure_full_pygame_stub()

import pygame  # noqa: E402
import main as main_mod  # noqa: E402
import settings  # noqa: E402
import types  # noqa: E402


def _ensure_event_queue():
    q = []
    if not hasattr(pygame.event, "Event"):
        pygame.event.Event = lambda etype, **kwargs: types.SimpleNamespace(type=etype, **kwargs)
    pygame.event.post = lambda ev: q.append(ev)
    pygame.event.clear = lambda: q.clear()

    def _get(*a, **k):
        out = list(q)
        q.clear()
        return out

    pygame.event.get = _get
    return q


def _ev(etype, **kwargs):
    return pygame.event.Event(etype, **kwargs)


class InputEventsAuditTests(_IsolatedDataMixin, unittest.TestCase):
    def setUp(self):
        self._enter_temp_data()
        self._old_settings_path = getattr(settings, "_SETTINGS_PATH", None)
        if hasattr(settings, "_SETTINGS_PATH"):
            settings._SETTINGS_PATH = os.path.join(self._td.name, "user_settings.json")
        self._old_custom_offs = dict(settings.GAME_SETTINGS.get("touch_custom_offsets", {}))
        self.queue = _ensure_event_queue()
        self.patches = [
            patch.object(main_mod, "play_sound", lambda *a, **k: None),
            patch.object(main_mod, "update_music", lambda *a, **k: None),
            patch.object(main_mod, "stop_computer_audio", lambda *a, **k: None),
        ]
        for p in self.patches:
            p.start()
        self.game = main_mod.Game()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        try:
            self.game.lan_host.stop()
        except Exception:
            pass
        try:
            self.game.lan_client.disconnect()
        except Exception:
            pass
        settings.GAME_SETTINGS["touch_custom_offsets"] = dict(self._old_custom_offs)
        if hasattr(settings, "_SETTINGS_PATH"):
            settings._SETTINGS_PATH = self._old_settings_path
        self._exit_temp_data()

    def _pump(self, events):
        self.queue.clear()
        self.queue.extend(events)
        return self.game.handle_events()

    def test_saves_feedback_and_actions_roundtrip(self):
        g = self.game
        g.state = "SAVES"
        # Save when no run is active should set feedback cleanly without AttributeError
        g._handle_saves_action(1, "save")
        self.assertTrue(bool(g.saves_feedback))
        self.assertGreater(g.saves_feedback_timer, 0.0)

        # Start run, save to slot 1, attempt overwrite, load, delete
        g.start_new_run()
        g.state = "SAVES"
        g._handle_saves_action(1, "save")
        self.assertIn("1", g.saves_feedback)
        g._handle_saves_action(1, "save")  # occupied
        self.assertTrue(bool(g.saves_feedback))
        g._handle_saves_action(1, "load")
        self.assertEqual(g.state, "PLAYING")
        g.state = "SAVES"
        g._handle_saves_action(1, "delete")
        self.assertTrue(bool(g.saves_feedback))

    def test_nan_inf_none_coordinates_never_crash(self):
        g = self.game
        for bad_pos in (
            (float("nan"), 100.0),
            (200.0, float("inf")),
            (float("-inf"), float("nan")),
            None,
            (),
            ("bad", "coord"),
        ):
            lx, ly = g._to_logical_pos(bad_pos)
            self.assertIsInstance(lx, int)
            self.assertIsInstance(ly, int)
            self.assertGreaterEqual(lx, 0)
            self.assertGreaterEqual(ly, 0)

        for fx, fy in (
            (float("nan"), 0.5),
            (0.5, float("inf")),
            (float("-inf"), float("nan")),
            (None, None),
        ):
            lx, ly = g._finger_to_logical(fx, fy)
            self.assertIsInstance(lx, int)
            self.assertIsInstance(ly, int)

        tc = g.touch
        tc.touch_seen = True
        tc._sync_layout()
        self.assertFalse(tc.handle_finger_down(1, (float("nan"), 100.0)))
        self.assertFalse(tc._hit_circle((float("nan"), 10.0), (100.0, 100.0), 30.0))
        tc._update_move((float("nan"), float("inf")))
        tc._update_aim((float("inf"), float("nan")))
        tc._update_move(tc.move_base)  # zero distance check
        tc._update_aim(tc.aim_base)
        self.assertIsNone(tc.handle_customizer_pointer("down", (float("nan"), 20.0)))
        self.assertIsNone(tc.handle_customizer_pointer("move", (float("inf"), 20.0)))

        # Through event queue in PLAYING
        g.start_new_run()
        self._pump([
            _ev(pygame.FINGERDOWN, finger_id=9, x=float("nan"), y=float("inf")),
            _ev(pygame.FINGERMOTION, finger_id=9, x=float("nan"), y=0.5),
            _ev(pygame.FINGERUP, finger_id=9, x=0.5, y=float("nan")),
            _ev(pygame.MOUSEMOTION, pos=(float("nan"), 100.0), buttons=(1, 0, 0)),
        ])

    def test_empty_buttons_tuple_across_all_states_and_codex(self):
        g = self.game
        g.start_new_run()
        states = [
            "MENU",
            "LAN_LOBBY",
            "LAN_CLIENT",
            "CHAOS_DRAFT",
            "PLAYING",
            "PAUSED",
            "ACCOUNTS",
            "SAVES",
            "MODS",
            "CODEX",
            "CHRONICLE",
            "TUTORIAL",
            "TOUCH_EDIT",
            "SETTINGS",
            "GAME_OVER",
            "VICTORY",
        ]
        for st in states:
            g.state = st
            if st == "ACCOUNTS":
                for tab in (0, 1):
                    g.acc_tab = tab
                    g._acc_mouse_drag = "thumb"
                    self._pump([_ev(pygame.MOUSEMOTION, pos=(640, 360), rel=(0, 5), buttons=())])
            elif st == "TOUCH_EDIT":
                g.touch.customizer_drag_node = "jump"
                self._pump([_ev(pygame.MOUSEMOTION, pos=(500, 300), rel=(2, 2), buttons=())])
                g.touch.customizer_drag_node = None
            else:
                self._pump([_ev(pygame.MOUSEMOTION, pos=(640, 360), rel=(0, 0), buttons=())])

        # Explicitly test CodexScreen._drag_y with empty buttons tuple
        g.codex.tab = 5
        g.codex._drag_y = 200
        g.codex.handle_event(_ev(pygame.MOUSEMOTION, pos=(200, 260), buttons=()))

    def test_touch_mouse_dedup_and_mods_codex_finger_drag_release(self):
        g = self.game
        g.start_new_run()

        # First mark real finger events active
        self._pump([_ev(pygame.FINGERDOWN, finger_id=1, x=0.5, y=0.5)])
        self.assertTrue(g._finger_events_seen)

        # Verify touch-emulated mouse UP/DOWN/MOTION events are filtered everywhere
        menu_rects = g._menu_button_rects()
        if menu_rects:
            rc = menu_rects[0]
            g.state = "MENU"
            self._pump([
                _ev(pygame.MOUSEBUTTONDOWN, pos=rc.center, button=1, touch=True),
                _ev(pygame.MOUSEMOTION, pos=rc.center, buttons=(1, 0, 0), touch=True),
                _ev(pygame.MOUSEBUTTONUP, pos=rc.center, button=1, touch=True),
            ])
            # Clicking "New Run" via touch-mouse should have been suppressed so state remains MENU
            self.assertEqual(g.state, "MENU")

        # Verify RoomEditor skips touch-emulated mouse events
        g.state = "PLAYING"
        g.editor.active = True
        obs_before = len(g.current_room.obstacles)
        self._pump([_ev(pygame.MOUSEBUTTONDOWN, pos=(640, 360), button=1, touch=True)])
        self.assertEqual(len(g.current_room.obstacles), obs_before)
        g.editor.active = False

        # Verify MODS touch drag inside code_box clears dragging_code cleanly on FINGERUP
        g.state = "MODS"
        g.mod_browser.on_enter()
        if not g.mod_browser.active_filename:
            g.mod_browser._trigger_button("new_mod")
        cbox = g.mod_browser._rects()["code_box"]
        vw = settings.get_view_width()
        fx = (cbox.x + 80) / float(vw)
        fy = (cbox.y + 30) / float(settings.SCREEN_HEIGHT)
        self._pump([
            _ev(pygame.FINGERDOWN, finger_id=2, x=fx, y=fy),
            _ev(pygame.FINGERMOTION, finger_id=2, x=fx + 0.05, y=fy + 0.05),
        ])
        self.assertTrue(g.mod_browser.dragging_code)
        self._pump([_ev(pygame.FINGERUP, finger_id=2, x=fx + 0.05, y=fy + 0.05)])
        self.assertFalse(g.mod_browser.dragging_code)

        # Verify CODEX touch drag sets _drag_y, scrolls, and clears _drag_y on FINGERUP
        g.state = "CODEX"
        g.codex.tab = 5  # Items list (>12 entries)
        row_box = g.codex._row_rects(1)[0]
        cx_f = row_box.centerx / float(vw)
        cy_f = row_box.centery / float(settings.SCREEN_HEIGHT)
        self._pump([
            _ev(pygame.FINGERDOWN, finger_id=3, x=cx_f, y=cy_f),
            _ev(pygame.FINGERMOTION, finger_id=3, x=cx_f, y=cy_f - 0.12),
        ])
        self.assertIsNotNone(g.codex._drag_y)
        self._pump([_ev(pygame.FINGERUP, finger_id=3, x=cx_f, y=cy_f - 0.12)])
        self.assertIsNone(g.codex._drag_y)

    def test_cutscene_and_playing_null_guards(self):
        g = self.game
        # CUTSCENE with cutscene = None: click, tap, key, step_frame
        g.cutscene = None
        g.state = "CUTSCENE"
        self._pump([_ev(pygame.MOUSEBUTTONDOWN, pos=(640, 360), button=1)])
        self.assertEqual(g.state, "PLAYING")

        g.state = "CUTSCENE"
        self._pump([_ev(pygame.FINGERDOWN, finger_id=1, x=0.5, y=0.5)])
        self.assertEqual(g.state, "PLAYING")

        g.state = "CUTSCENE"
        g.step_frame(1.0)
        self.assertEqual(g.state, "PLAYING")

        # PLAYING with player = None: clicks, taps, keys, update
        g.start_new_run()
        g.player = None
        g.state = "PLAYING"
        act_rc = g.ui.get_active_relic_rect()
        inv_use_rc = g.ui.get_inventory_use_rect()
        slot_rects, page_rect = g.ui.get_inventory_slot_rects(True)
        clicks = [
            _ev(pygame.MOUSEBUTTONDOWN, pos=page_rect.center, button=1),
            _ev(pygame.MOUSEBUTTONDOWN, pos=slot_rects[0].center, button=1),
            _ev(pygame.FINGERDOWN, finger_id=4, x=page_rect.centerx / 1280.0, y=page_rect.centery / 720.0),
            _ev(pygame.KEYDOWN, key=pygame.K_1, mod=0, unicode="1"),
            _ev(pygame.KEYDOWN, key=pygame.K_0, mod=0, unicode="0"),
            _ev(pygame.KEYDOWN, key=pygame.K_LEFTBRACKET, mod=0, unicode="["),
            _ev(pygame.KEYDOWN, key=pygame.K_RIGHTBRACKET, mod=0, unicode="]"),
            _ev(pygame.KEYDOWN, key=settings.get_keybind("jump"), mod=0, unicode=""),
            _ev(pygame.KEYDOWN, key=settings.get_keybind("relic"), mod=0, unicode=""),
            _ev(pygame.KEYDOWN, key=settings.get_keybind("bomb"), mod=0, unicode=""),
        ]
        if act_rc is not None:
            clicks.append(_ev(pygame.MOUSEBUTTONDOWN, pos=act_rc.center, button=1))
        if inv_use_rc is not None:
            clicks.append(_ev(pygame.MOUSEBUTTONDOWN, pos=inv_use_rc.center, button=1))
        self._pump(clicks)
        g._update_playing(1.0)
        self.assertEqual(g.state, "MENU")

    def test_dense_ui_clicks_all_screens_no_crashes(self):
        g = self.game
        g.start_new_run()

        # Menu click items (except exit=8)
        for idx in range(8):
            self.assertTrue(g._activate_menu_item(idx))

        # Pause items
        for idx in (0, 1, 2, 3, 4, 5, 6):
            g.start_new_run()
            g.state = "PAUSED"
            g._activate_pause_item(idx)

        # Settings all rows +/-
        g.state = "SETTINGS"
        cnt = g._settings_row_count()
        for row_idx in range(cnt):
            g._activate_settings_row(row_idx, step=1)
            g._activate_settings_row(row_idx, step=-1)

        # LAN Lobby buttons + keypad
        g._open_lan_lobby(prev_state="MENU")
        lrc = g._lan_lobby_rects()
        for bk in ("scan", "p2_prev", "p2_next", "back"):
            self._pump([_ev(pygame.MOUSEBUTTONDOWN, pos=lrc[bk].center, button=1)])
        g.state = "LAN_LOBBY"
        for ch, krc in lrc["keypad"]:
            self._pump([_ev(pygame.MOUSEBUTTONDOWN, pos=krc.center, button=1)])

        # Touch customizer buttons (preset, reset, back)
        g.state = "TOUCH_EDIT"
        g.touch_edit_return_state = "TUTORIAL"
        tb = g.touch.get_customizer_toolbar_rects()
        for k in ("preset", "reset", "save"):
            self._pump([_ev(pygame.MOUSEBUTTONDOWN, pos=tb[k].center, button=1)])
        self.assertEqual(g.state, "TUTORIAL")

        # Accounts dense clicks across both tabs
        g.state = "ACCOUNTS"
        for tab in (0, 1):
            g.acc_tab = tab
            for x in range(140, 1180, 180):
                for y in range(120, 660, 90):
                    g._handle_accounts_click(x, y)

        # ModBrowser triggers
        mb = g.mod_browser
        mb.on_enter()
        for bkey in (
            "btn_contacts",
            "close_contacts",
            "tab_sources",
            "tab_mods",
            "ai_toggle",
            "ai_cfg_btn",
            "ai_cfg_btn",
            "ai_prompt_clr",
            "btn_find",
            "find_next",
            "find_prev",
            "find_close",
            "new_mod",
            "snip_hero",
            "btn_undo",
            "btn_redo",
            "btn_save",
            "btn_toggle",
            "reload",
            "btn_del",
        ):
            mb._trigger_button(bkey)

    def test_out_of_range_keybinds_and_key_pressed_guard(self):
        g = self.game
        g.start_new_run()
        self.assertFalse(g._key_pressed(None, pygame.K_w))
        self.assertFalse(g._key_pressed((0, 0), 99999999))
        self.assertFalse(g._key_pressed((0, 0), -1))
        self.assertFalse(g._key_pressed((0, 0), 0))
        self.assertTrue(g._key_pressed((0, 1, 0), 1))

        old_kb = dict(settings.GAME_SETTINGS.get("keybinds", {}))
        try:
            settings.GAME_SETTINGS["keybinds"] = dict(old_kb)
            settings.GAME_SETTINGS["keybinds"]["up"] = 99999999
            settings.GAME_SETTINGS["keybinds"]["down"] = -5
            settings.GAME_SETTINGS["keybinds"]["left"] = 0
            settings.GAME_SETTINGS["keybinds"]["dash"] = 88888888
            with patch.object(pygame.key, "get_pressed", lambda: (0,) * 512):
                g.state = "PLAYING"
                g._update_playing(1.0)
                self._pump([_ev(pygame.KEYDOWN, key=pygame.K_w, mod=0, unicode="w")])
                g.state = "LAN_CLIENT"
                g._update_lan_client(1.0)
        finally:
            settings.GAME_SETTINGS["keybinds"] = old_kb

    def test_signed_touch_mouseid_missing_attrs_and_chronicle_touch(self):
        g = self.game
        g.start_new_run()
        self.assertTrue(g._is_raw_touch_mouse_event(_ev(pygame.MOUSEBUTTONDOWN, pos=(100, 100), button=1, which=-1)))
        self.assertTrue(g._is_raw_touch_mouse_event(_ev(pygame.MOUSEBUTTONDOWN, pos=(100, 100), button=1, which=4294967295)))
        self.assertFalse(g._is_raw_touch_mouse_event(_ev(pygame.MOUSEBUTTONDOWN, pos=(100, 100), button=1, which=0)))

        # FINGERDOWN/MOTION/UP omitting finger_id in PLAYING & LAN_CLIENT
        for st in ("PLAYING", "LAN_CLIENT"):
            g.state = st
            self._pump([
                _ev(pygame.FINGERDOWN, x=0.18, y=0.72),
                _ev(pygame.FINGERMOTION, x=0.22, y=0.70),
                _ev(pygame.FINGERUP, x=0.22, y=0.70),
            ])

        # CHRONICLE touch forwarding + missing event attrs on sub-screens
        g.state = "CHRONICLE"
        self._pump([
            _ev(pygame.FINGERDOWN, finger_id=1, x=0.5, y=0.5),
            _ev(pygame.FINGERMOTION, finger_id=1, x=0.52, y=0.52),
            _ev(pygame.FINGERUP, finger_id=1, x=0.52, y=0.52),
        ])
        for screen_obj in (g.chronicle, g.codex, g.mod_browser):
            screen_obj.handle_event(_ev(pygame.MOUSEMOTION))
            screen_obj.handle_event(_ev(pygame.MOUSEBUTTONDOWN))
            screen_obj.handle_event(_ev(pygame.MOUSEWHEEL))
        g.console.handle_event(_ev(pygame.MOUSEWHEEL), g)
        g.console.handle_event(_ev(pygame.MOUSEBUTTONDOWN), g)
        g.editor.handle_event(_ev(pygame.MOUSEWHEEL), g)
        g.editor.handle_event(_ev(pygame.MOUSEBUTTONDOWN), g)

    def test_accounts_backup_click_error_resilience(self):
        g = self.game
        g.state = "ACCOUNTS"
        g.acc_tab = 1
        px, py, pw, ph, _, _ = g._accounts_layout()
        content_y = py + 148
        btn_y = py + ph - 104
        export_pt = (px + 40, content_y + 10)
        restore_pt = (px + 40, btn_y + 10)
        merge_pt = (px + 260, btn_y + 10)

        with patch.object(g.account_manager, "export_full_backup", return_value=""):
            self.assertTrue(g._handle_accounts_click(*export_pt))
            self.assertIn("failed", g.acc_status.lower())

        with patch.object(g.account_manager, "export_full_backup", side_effect=OSError("readonly")):
            self.assertTrue(g._handle_accounts_click(*export_pt))
            self.assertIn("error", g.acc_status.lower())

        fake_backups = [{"path": "/nonexistent/backup.json", "name": "backup.json"}]
        with patch.object(g.account_manager, "list_backups", return_value=fake_backups):
            with patch.object(g.account_manager, "restore_full_backup", return_value={"ok": False, "error": "corrupt"}):
                self.assertTrue(g._handle_accounts_click(*restore_pt))
                self.assertIn("corrupt", g.acc_status.lower())
                self.assertTrue(g._handle_accounts_click(*merge_pt))
                self.assertIn("corrupt", g.acc_status.lower())
            with patch.object(g.account_manager, "restore_full_backup", side_effect=OSError("io fail")):
                self.assertTrue(g._handle_accounts_click(*restore_pt))
                self.assertIn("error", g.acc_status.lower())
                self.assertTrue(g._handle_accounts_click(*merge_pt))
                self.assertIn("error", g.acc_status.lower())


if __name__ == "__main__":
    unittest.main()
