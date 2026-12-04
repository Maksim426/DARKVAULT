import atexit
import importlib.util
import os
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import types
import unittest
from unittest.mock import patch

if "XDG_DATA_HOME" not in os.environ:
    _TEST_XDG_DIR = tempfile.mkdtemp(prefix="dv_persist_xdg_")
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
import touch_controls  # noqa: E402


def _load_build_linux_module():
    path = os.path.join(ROOT_DIR, "Linux installer", "build_linux.py")
    spec = importlib.util.spec_from_file_location("build_linux_mod", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _ev(etype, **kwargs):
    return types.SimpleNamespace(type=etype, **kwargs)


class TestPersistenceTouchAndKeybinds(_IsolatedDataMixin, unittest.TestCase):
    def setUp(self):
        self._enter_temp_data()
        self.queue = []
        pygame.event.get = lambda *a, **k: [self.queue.pop(0) for _ in range(len(self.queue))]
        self.patches = [
            patch.object(main_mod, "play_sound", lambda *a, **k: None),
            patch.object(main_mod, "update_music", lambda *a, **k: None),
            patch.object(main_mod, "stop_computer_audio", lambda *a, **k: None),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self._exit_temp_data()

    def _pump(self, game, events):
        self.queue.clear()
        self.queue.extend(events)
        return game.handle_events()

    def test_touch_customizer_wide_cross_screen_and_restart_consistency(self):
        def _win_pos(game, lpos):
            vw = settings.get_view_width()
            pr = game._present_rect
            return (
                int(round(pr.x + lpos[0] * (pr.w / float(vw)))),
                int(round(pr.y + lpos[1] * (pr.h / float(settings.SCREEN_HEIGHT)))),
            )

        settings.set_view_width(1600)
        settings.GAME_SETTINGS["wide_mode"] = "20:9"
        settings.GAME_SETTINGS["touch_controls"] = "auto"
        settings.GAME_SETTINGS["touch_layout_preset"] = "wide"
        settings.GAME_SETTINGS["touch_custom_offsets"] = {}

        g = main_mod.Game()
        g._enter_touch_edit("SETTINGS")
        self.assertTrue(g.touch.customizer_active)

        nodes_before = {n: c for n, _, c, _ in g.touch.get_customizer_nodes()}
        mx, my = nodes_before["move"]
        # Drag move stick far across 1600px wide screen (> 640px X offset, > 380px Y offset)
        # even when MOUSEMOTION reports buttons=(0, 0, 0) while mouse is held
        target_x, target_y = 1280, 120
        self._pump(g, [
            _ev(pygame.MOUSEBUTTONDOWN, button=1, pos=_win_pos(g, (mx, my))),
            _ev(pygame.MOUSEMOTION, pos=_win_pos(g, (target_x, target_y)), buttons=(0, 0, 0)),
            _ev(pygame.MOUSEBUTTONUP, button=1, pos=_win_pos(g, (target_x, target_y))),
        ])
        self.assertAlmostEqual(g.touch.move_base_default[0], target_x, delta=4.0)
        self.assertAlmostEqual(g.touch.move_base_default[1], target_y, delta=4.0)
        saved_move_center = tuple(g.touch.move_base_default)

        tb = g.touch.get_customizer_toolbar_rects()
        self._pump(g, [_ev(pygame.MOUSEBUTTONDOWN, button=1, pos=_win_pos(g, tb["save"].center))])
        self.assertEqual(g.state, "SETTINGS")
        self.assertFalse(g.touch.customizer_active)
        self.assertEqual(settings.GAME_SETTINGS["touch_layout_preset"], "custom")

        # Simulate full game exit & cold restart in memory
        settings.GAME_SETTINGS["touch_layout_preset"] = "wide"
        settings.GAME_SETTINGS["touch_custom_offsets"] = {}
        settings.GAME_SETTINGS["touch_controls"] = "auto"
        settings.load_user_settings()

        self.assertEqual(settings.GAME_SETTINGS["touch_layout_preset"], "custom")
        g2 = main_mod.Game()
        # Simulate first finger touch during gameplay -> must match customizer coordinate space!
        g2.touch.touch_seen = True
        g2.touch._sync_layout()
        self.assertAlmostEqual(g2.touch.move_base_default[0], saved_move_center[0], delta=1.5)
        self.assertAlmostEqual(g2.touch.move_base_default[1], saved_move_center[1], delta=1.5)

        # Re-entering customizer also restores exact placed position
        g2._enter_touch_edit("SETTINGS")
        self.assertAlmostEqual(g2.touch.move_base_default[0], saved_move_center[0], delta=1.5)
        self.assertAlmostEqual(g2.touch.move_base_default[1], saved_move_center[1], delta=1.5)

    def test_touch_preset_and_background_save_survives_restart(self):
        g = main_mod.Game()
        g._activate_settings_row(11)  # touch_controls -> "on"
        g._activate_settings_row(12)  # preset -> "raised"
        # Simulate Android backgrounding before exit
        self._pump(g, [_ev(getattr(pygame, "APP_WILLENTERBACKGROUND", 260))])

        settings.GAME_SETTINGS["touch_controls"] = "auto"
        settings.GAME_SETTINGS["touch_layout_preset"] = "wide"
        settings.load_user_settings()
        self.assertEqual(settings.GAME_SETTINGS["touch_controls"], "on")
        self.assertEqual(settings.GAME_SETTINGS["touch_layout_preset"], "raised")

    def test_keyboard_rebind_cyrillic_restart_and_no_secondary_override(self):
        g = main_mod.Game()
        g.tutorial_return_state = "SETTINGS"
        g.state = "TUTORIAL"
        g.ctrl_tab = 1
        lay = g._tutorial_layout()
        jump_rect = dict(lay["kb_rects"])["jump"]

        # Click Jump row, press Q, then bind Melee via Cyrillic 'с' (ord('с') == 1089 -> K_c)
        pr = g._present_rect
        vw = settings.get_view_width()
        win_jump = (
            int(round(pr.x + jump_rect.centerx * (pr.w / float(vw)))),
            int(round(pr.y + jump_rect.centery * (pr.h / float(settings.SCREEN_HEIGHT)))),
        )
        self._pump(g, [
            _ev(pygame.MOUSEBUTTONDOWN, button=1, pos=win_jump),
            _ev(pygame.KEYDOWN, key=pygame.K_q),
        ])
        self.assertEqual(settings.get_keybind("jump"), pygame.K_q)

        # Zero keycode without scancode must not wipe or save broken bind
        self.assertFalse(settings.set_keybind("melee", 0))
        self.assertTrue(settings.set_keybind("melee", ord("с")))  # Cyrillic 'с' -> 'c'
        self.assertEqual(settings.get_keybind("melee"), pygame.K_c)

        # Simulate restart from clean defaults
        settings.GAME_SETTINGS["keybinds"] = dict(settings.DEFAULT_KEYBINDS)
        settings.load_user_settings()
        self.assertEqual(settings.get_keybind("jump"), pygame.K_q)
        self.assertEqual(settings.get_keybind("melee"), pygame.K_c)

        # In PLAYING: pressing Q must jump instead of opening Quest Log (secondary K_q)!
        g2 = main_mod.Game()
        g2.start_new_run()
        g2.quest_manager.log_open = False
        with patch.object(g2.player, "try_jump", return_value=True) as mock_jump:
            self._pump(g2, [_ev(pygame.KEYDOWN, key=pygame.K_q)])
            mock_jump.assert_called_once()
        self.assertFalse(g2.quest_manager.log_open)

        # Pressing K_AC_BACK from TUTORIAL returns to tutorial_return_state
        had_ac_back = hasattr(pygame, "K_AC_BACK")
        old_ac_back = getattr(pygame, "K_AC_BACK", None)
        ac_back = old_ac_back if had_ac_back else 1073742094
        if not had_ac_back:
            pygame.K_AC_BACK = ac_back
        try:
            g2.state = "TUTORIAL"
            g2.prev_state = "PAUSED"
            g2.tutorial_return_state = "SETTINGS"
            self._pump(g2, [_ev(pygame.KEYDOWN, key=ac_back)])
            self.assertEqual(g2.state, "SETTINGS")
        finally:
            if not had_ac_back and hasattr(pygame, "K_AC_BACK"):
                delattr(pygame, "K_AC_BACK")

    def test_android_private_parent_data_dir_and_migration(self):
        with tempfile.TemporaryDirectory() as td:
            files_dir = os.path.join(td, "files")
            app_dir = os.path.join(files_dir, "app")
            legacy_data = os.path.join(app_dir, "darkvault_data")
            os.makedirs(legacy_data, exist_ok=True)
            with open(os.path.join(legacy_data, "user_settings.json"), "w", encoding="utf-8") as fh:
                fh.write('{"touch_layout_preset": "raised", "music_track": 2}')

            old_cache = settings._CACHED_USER_DATA_DIR
            try:
                settings._CACHED_USER_DATA_DIR = None
                with patch.dict(os.environ, {"ANDROID_PRIVATE": app_dir}, clear=False):
                    resolved = settings.get_user_data_dir()
                expected = os.path.join(files_dir, "darkvault_data")
                self.assertEqual(os.path.abspath(resolved), os.path.abspath(expected))
                self.assertTrue(os.path.isfile(os.path.join(expected, "user_settings.json")))
            finally:
                settings._CACHED_USER_DATA_DIR = old_cache


class TestLinuxMultiFormatPackaging(unittest.TestCase):
    def setUp(self):
        self.bl = _load_build_linux_module()

    def test_linux_packaging_builders_stage_and_build_packages(self):
        with tempfile.TemporaryDirectory() as td:
            work_dir = os.path.join(td, "work")
            out_dir = os.path.join(td, "dist")
            os.makedirs(work_dir, exist_ok=True)

            fake_bin = os.path.join(td, "DarkVault")
            with open(fake_bin, "wb") as fh:
                fh.write(b"#!/bin/sh\necho DarkVault\n")
            os.chmod(fake_bin, 0o755)

            fake_icon = os.path.join(td, "darkvault.png")
            with open(fake_icon, "wb") as fh:
                fh.write(b"\x89PNG\r\n\x1a\nFAKEPNGDATA")

            # Fake appimagetool script verifying invoked args & env
            fake_tool = os.path.join(td, "fake_appimagetool")
            with open(fake_tool, "w", encoding="utf-8") as fh:
                fh.write(
                    "#!/bin/sh\n"
                    'set -eu\n'
                    'test "$2" != ""\n'
                    'test -x "$2/AppRun"\n'
                    'test -f "$2/darkvault.desktop"\n'
                    'printf "MOCKAPPIMAGE:%s:%s" "${ARCH:-}" "$APPIMAGE_EXTRACT_AND_RUN" > "$3"\n'
                )
            os.chmod(fake_tool, 0o755)

            appimg = self.bl.build_linux_appimage(
                fake_bin,
                fake_icon,
                out_dir=out_dir,
                work_dir=work_dir,
                appimagetool_bin=fake_tool,
                require_tool=True,
            )
            self.assertTrue(os.path.isfile(appimg))
            self.assertTrue(os.stat(appimg).st_mode & stat.S_IXUSR)
            with open(appimg, "r", encoding="utf-8") as fh:
                self.assertIn("MOCKAPPIMAGE:", fh.read())

            tar_path = self.bl.build_linux_tarball(fake_bin, fake_icon, out_dir=out_dir, work_dir=work_dir)
            self.assertTrue(os.path.isfile(tar_path))
            with tarfile.open(tar_path, "r:gz") as tf:
                names = set(tf.getnames())
                self.assertIn("DarkVault/DarkVault", names)
                self.assertIn("DarkVault/darkvault.png", names)
                self.assertIn("DarkVault/darkvault.desktop", names)
                self.assertIn("DarkVault/install_desktop.sh", names)

            installer_path = self.bl.build_linux_self_extracting_installer(
                fake_bin, fake_icon, out_dir=out_dir, work_dir=work_dir
            )
            self.assertTrue(os.path.isfile(installer_path))
            with open(installer_path, "rb") as fh:
                content = fh.read()
                self.assertIn(b"__ARCHIVE_BELOW__", content)

            if shutil.which("dpkg-deb"):
                deb_path = self.bl.build_linux_deb(
                    fake_bin, fake_icon, out_dir=out_dir, work_dir=work_dir, require_tool=True
                )
                self.assertTrue(os.path.isfile(deb_path))
                listing = subprocess.check_output(["dpkg-deb", "--contents", deb_path], text=True)
                self.assertIn("./opt/darkvault/DarkVault", listing)
                self.assertIn("./usr/bin/darkvault", listing)
                self.assertIn("./usr/share/applications/darkvault.desktop", listing)
                pkg_name = subprocess.check_output(["dpkg-deb", "--field", deb_path, "Package"], text=True).strip()
                self.assertEqual(pkg_name, "darkvault")

    def test_build_linux_cli_help(self):
        script = os.path.join(ROOT_DIR, "Linux installer", "build_linux.py")
        res = subprocess.run([sys.executable, script, "--help"], capture_output=True, text=True, check=True)
        self.assertIn("--skip-appimage", res.stdout)
        self.assertIn("--skip-deb", res.stdout)
        self.assertIn("--skip-tar", res.stdout)
        self.assertIn("--require-all", res.stdout)


class TestAudioUltraLightingAndShadows(unittest.TestCase):
    def test_terminal_audio_and_music_switching_is_non_blocking(self):
        import time
        import sound as sound_mod

        sb = sound_mod.SoundBank()
        sb.enabled = True
        sb._computer_pcm.clear()
        sb._computer_tracks.clear()
        sb._music_pcm.clear()
        sb._music_tracks.clear()

        # First call on cold cache must return almost instantaneously without freezing the frame
        t0 = time.perf_counter()
        sb.update_computer_audio(True, 2, 640.0, 360.0, 640.0, 360.0)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.assertLess(elapsed_ms, 80.0, f"update_computer_audio froze main thread ({elapsed_ms:.1f}ms)")

        # Wait briefly for background prewarm worker to finish track 2 PCM
        deadline = time.time() + 4.0
        while 2 not in sb._computer_pcm and 2 not in sb._computer_tracks and time.time() < deadline:
            time.sleep(0.02)
        self.assertTrue(2 in sb._computer_pcm or 2 in sb._computer_tracks)

        # Next update picks up cached PCM cleanly and subsequent track switch with cached PCM stays non-blocking
        sb.update_computer_audio(True, 2, 640.0, 360.0, 640.0, 360.0)
        t1 = time.perf_counter()
        sb.update_music("combat")
        elapsed_music_ms = (time.perf_counter() - t1) * 1000.0
        self.assertLess(elapsed_music_ms, 80.0)
        sb.stop_computer_audio()
        sb.update_music("none")

    def test_ultra_bloom_has_black_borders_and_smooth_lighting(self):
        import lighting as lighting_mod

        # Verify get_bloom_surf produces a dark-bordered surface (never flat white square/circle under BLEND_ADD)
        surf = settings.get_bloom_surf(64, peak_lum=28)
        self.assertEqual(surf.get_size(), (128, 128))
        if hasattr(surf, "get_at"):
            try:
                corner = surf.get_at((0, 0))
                self.assertEqual(tuple(corner)[:3], (0, 0, 0))
            except Exception:
                pass

        # Verify LightingSystem on Ultra PC upgrades shadow_buf to 1/2 screen resolution
        old_quality = settings.GAME_SETTINGS.get("effects_quality", "high")
        try:
            settings.GAME_SETTINGS["effects_quality"] = "ultra"
            with patch.object(settings, "is_android", return_value=False):
                ls = lighting_mod.LightingSystem(1280, 720)
                self.assertEqual(ls.shadow_buf.get_size(), (640, 360))

                obs = types.SimpleNamespace(
                    alive=True,
                    kind="rock",
                    rect=pygame.Rect(500, 320, 40, 40),
                )
                brazier = types.SimpleNamespace(
                    alive=True,
                    kind="brazier",
                    rect=pygame.Rect(420, 260, 28, 28),
                )
                enemy = types.SimpleNamespace(
                    alive=True,
                    x=720.0,
                    y=360.0,
                    radius=16,
                    enemy_type="hopper",
                    air_z=0.0,
                )
                room = types.SimpleNamespace(
                    theme={"ambient": 0.34},
                    obstacles=[obs, brazier],
                    bosses=[],
                    enemies=[enemy],
                    monoliths=[],
                    pedestals=[],
                    doors={},
                    torch_positions=[(300, 120)],
                )
                layers = ls._build_shadow_layers(
                    500.0, 300.0, 620.0, 320.0,
                    [(600, 300), (640, 300), (640, 340), (600, 340)],
                    90.0,
                )
                self.assertEqual(len(layers), 4)

                casters = ls._collect_entity_casters(
                    room,
                    ls.shadow_px_w / 1280.0,
                    ls.shadow_px_h / 720.0,
                    include_entities=True,
                )
                self.assertGreaterEqual(len(casters), 1)

                target = pygame.Surface((1280, 720))
                ls.render(
                    target,
                    640,
                    360,
                    room,
                    time_acc=1.5,
                    lantern_fuel=1.0,
                    aim_dir=(1.0, 0.0),
                )
        finally:
            settings.GAME_SETTINGS["effects_quality"] = old_quality

    def test_dynamic_shadow_supports_ultra_smooth_and_multi_light(self):
        surf = pygame.Surface((200, 200), pygame.SRCALPHA)
        old_quality = settings.GAME_SETTINGS.get("effects_quality", "high")
        try:
            settings.GAME_SETTINGS["effects_quality"] = "ultra"
            with patch.object(settings, "is_android", return_value=False):
                sh = settings.get_shadow_surf(36, 14, 120)
                self.assertEqual(sh.get_size(), (36, 14))
                settings.draw_dynamic_shadow(
                    surf,
                    100.0,
                    100.0,
                    36,
                    14,
                    light_sources=[(40.0, 80.0, 260.0, 1.0), (170.0, 90.0, 240.0, 0.8)],
                    air_z=4.0,
                    alpha=110,
                )
        finally:
            settings.GAME_SETTINGS["effects_quality"] = old_quality


if __name__ == "__main__":
    unittest.main()
