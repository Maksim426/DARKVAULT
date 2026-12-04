import ast
import os
import sys
import types
import unittest

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAME_DIR = os.path.join(ROOT_DIR, "GAME")
if GAME_DIR not in sys.path:
    sys.path.insert(0, GAME_DIR)


def _install_pygame_stub():
    if "pygame" in sys.modules:
        return sys.modules["pygame"]

    pg = types.ModuleType("pygame")
    pg.SRCALPHA = 65536
    pg.BLEND_MULT = 3
    pg.BLEND_ADD = 1
    pg.K_w = 119
    pg.K_s = 115
    pg.K_a = 97
    pg.K_d = 100
    pg.K_UP = 1073741906
    pg.K_DOWN = 1073741905
    pg.K_LEFT = 1073741904
    pg.K_RIGHT = 1073741903
    pg.K_LSHIFT = 1073742049
    pg.K_f = 102
    pg.K_v = 118
    pg.K_x = 120
    pg.K_e = 101
    pg.K_SPACE = 32
    pg.K_TAB = 9

    class Rect:
        def __init__(self, x=0, y=0, w=0, h=0):
            if hasattr(x, "__len__") and len(x) == 4:
                x, y, w, h = x
            self.x = int(x)
            self.y = int(y)
            self.w = int(w)
            self.h = int(h)

        @property
        def width(self):
            return self.w

        @property
        def height(self):
            return self.h

        @property
        def left(self):
            return self.x

        @property
        def right(self):
            return self.x + self.w

        @property
        def top(self):
            return self.y

        @property
        def bottom(self):
            return self.y + self.h

        @property
        def centerx(self):
            return self.x + self.w // 2

        @property
        def centery(self):
            return self.y + self.h // 2

        @property
        def center(self):
            return (self.centerx, self.centery)

        @property
        def topleft(self):
            return (self.x, self.y)

        def inflate(self, dw, dh):
            return Rect(self.x - dw // 2, self.y - dh // 2, self.w + dw, self.h + dh)

    class Surface:
        def __init__(self, size, flags=0):
            self._w = max(1, int(size[0]))
            self._h = max(1, int(size[1]))
            self._flags = flags
            self._pixels = {}

        def get_size(self):
            return (self._w, self._h)

        def get_width(self):
            return self._w

        def get_height(self):
            return self._h

        def get_bitsize(self):
            return 32

        def convert(self):
            return self

        def convert_alpha(self):
            return self

        def fill(self, color, rect=None, special_flags=0):
            return Rect(0, 0, self._w, self._h)

        def blit(self, source, dest, area=None, special_flags=0):
            return Rect(0, 0, source.get_width(), source.get_height())

        def set_at(self, pos, color):
            self._pixels[(int(pos[0]), int(pos[1]))] = color

        def get_clip(self):
            return Rect(0, 0, self._w, self._h)

        def set_clip(self, rc):
            pass

    pg.Rect = Rect
    pg.Surface = Surface

    display = types.ModuleType("pygame.display")
    display.get_init = lambda: False
    display.get_surface = lambda: None
    pg.__path__ = []
    pg.display = display
    sys.modules["pygame.display"] = display

    draw = types.ModuleType("pygame.draw")
    draw.rect = lambda *a, **kw: Rect(0, 0, 1, 1)
    draw.line = lambda *a, **kw: Rect(0, 0, 1, 1)
    draw.circle = lambda *a, **kw: Rect(0, 0, 1, 1)
    draw.ellipse = lambda *a, **kw: Rect(0, 0, 1, 1)
    draw.polygon = lambda *a, **kw: Rect(0, 0, 1, 1)
    pg.draw = draw
    sys.modules["pygame.draw"] = draw

    gfxdraw = types.ModuleType("pygame.gfxdraw")
    gfxdraw.filled_circle = lambda *a, **kw: None
    gfxdraw.aacircle = lambda *a, **kw: None
    gfxdraw.filled_ellipse = lambda *a, **kw: None
    gfxdraw.aaellipse = lambda *a, **kw: None
    gfxdraw.filled_polygon = lambda *a, **kw: None
    gfxdraw.aapolygon = lambda *a, **kw: None
    pg.gfxdraw = gfxdraw
    sys.modules["pygame.gfxdraw"] = gfxdraw

    transform = types.ModuleType("pygame.transform")
    transform.scale = lambda s, size, dst=None: dst if dst is not None else Surface(size, s._flags)
    transform.smoothscale = lambda s, size, dst=None: dst if dst is not None else Surface(size, s._flags)
    pg.transform = transform
    sys.modules["pygame.transform"] = transform

    image = types.ModuleType("pygame.image")
    image.frombytes = lambda data, size, fmt: Surface(size, pg.SRCALPHA)
    image.fromstring = lambda data, size, fmt: Surface(size, pg.SRCALPHA)
    pg.image = image
    sys.modules["pygame.image"] = image

    font_mod = types.ModuleType("pygame.font")
    font_mod.Font = lambda *a, **kw: types.SimpleNamespace(
        render=lambda *fa, **fkw: Surface((12, 12), pg.SRCALPHA),
        size=lambda txt: (len(str(txt)) * 8, 12),
    )
    pg.font = font_mod
    sys.modules["pygame.font"] = font_mod

    mixer = types.ModuleType("pygame.mixer")
    mixer.get_init = lambda: None
    pg.mixer = mixer
    sys.modules["pygame.mixer"] = mixer

    sys.modules["pygame"] = pg
    return pg


class TestGamePerfAndItchWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _install_pygame_stub()
        import settings
        import room
        import sound

        cls.settings = settings
        cls.room = room
        cls.sound = sound

    def test_prewarm_populates_common_caches_and_quantizes(self):
        self.settings.clear_render_caches(include_text=False)
        self.settings.prewarm_common_render_caches(view_w=1280, light_w=480, light_h=270)
        self.assertGreater(len(self.settings._RADIAL_LIGHT_CACHE), 0)
        self.assertGreater(len(self.settings._SHADOW_CACHE), 0)
        self.assertGreater(len(self.settings._PARTICLE_CACHE), 0)
        self.assertGreater(len(self.settings._DISC_CACHE), 0)
        self.assertGreater(len(self.settings._VIGNETTE_CACHE), 0)

        # Quantization avoids unique surface rebuilds on slight flicker oscillations
        s1 = self.settings.get_radial_light_surf(197.0, 151)
        s2 = self.settings.get_radial_light_surf(199.0, 156)
        self.assertIs(s1, s2)

        p1 = self.settings.get_particle_surf(2, 232, 170)
        p2 = self.settings.get_particle_surf(2, 238, 185)
        self.assertIs(p1, p2)

    def test_wide_backdrop_strip_caching(self):
        pg = sys.modules["pygame"]
        screen = pg.Surface((1600, 720))
        self.room._WIDE_BACKDROP_CACHE.clear()
        self.room.draw_wide_backdrop(screen, 1600, 160, {"bg": (8, 8, 8), "wall": (14, 14, 14), "wall_top": (30, 30, 30), "wall_trim": (74, 74, 74)}, extra_pad=32)
        self.assertEqual(len(self.room._WIDE_BACKDROP_CACHE), 1)

    def test_sound_pcm_yield_synthesis(self):
        bank = object.__new__(self.sound.SoundBank)
        bank._sample_rate = 22050
        bank._mixer_channels = 2
        pcm = bank._render_music_pcm("menu", yield_sleep=0.0001)
        self.assertIsInstance(pcm, bytes)
        self.assertGreater(len(pcm), 1000)

    def test_ast_cache_preservation_and_preview_throttling(self):
        with open(os.path.join(GAME_DIR, "main.py"), "r", encoding="utf-8") as fh:
            main_src = fh.read()
        with open(os.path.join(GAME_DIR, "saves.py"), "r", encoding="utf-8") as fh:
            saves_src = fh.read()

        main_tree = ast.parse(main_src)
        saves_tree = ast.parse(saves_src)

        def _find_func(tree, name):
            for node in ast.walk(tree):
                if isinstance(node, ast.FunctionDef) and node.name == name:
                    return node
            return None

        gen_floor = _find_func(main_tree, "_generate_floor")
        self.assertIsNotNone(gen_floor)
        gen_calls = [
            getattr(n.func, "id", "")
            for n in ast.walk(gen_floor)
            if isinstance(n, ast.Call)
        ]
        self.assertNotIn("clear_render_caches", gen_calls)
        self.assertIn("self._prewarm_floor_assets" if False else "_prewarm_floor_assets", [
            getattr(n.func, "attr", getattr(n.func, "id", ""))
            for n in ast.walk(gen_floor)
            if isinstance(n, ast.Call)
        ])

        load_slot = _find_func(saves_tree, "load_run_from_slot")
        self.assertIsNotNone(load_slot)
        load_calls = [
            getattr(n.func, "id", "")
            for n in ast.walk(load_slot)
            if isinstance(n, ast.Call)
        ]
        self.assertNotIn("clear_render_caches", load_calls)

        ret_menu = _find_func(main_tree, "_return_to_menu")
        self.assertIsNotNone(ret_menu)
        self.assertIn("BLEND_MULT", main_src)
        self.assertIn("invalidate_cache", main_src)

    def test_itch_workflow_security_and_channels(self):
        wf_path = os.path.join(ROOT_DIR, ".github", "workflows", "build-installers.yml")
        with open(wf_path, "r", encoding="utf-8") as fh:
            wf = fh.read()
        self.assertNotIn("\t", wf)
        self.assertNotIn("MheRIQC1YyHkVuX7kuyjDdyrTFvWv79T4ooEBEn4", wf)
        self.assertIn("secrets.BUTLER_API_KEY", wf)
        self.assertIn("maksim426/darkvault-game:windows", wf)
        for chan in (
            "maksim426/darkvault-game:windows",
            "maksim426/darkvault-game:linux",
            "maksim426/darkvault-game:linux-deb",
            "maksim426/darkvault-game:linux-tar-gz",
            "maksim426/darkvault-game:android",
        ):
            self.assertIn(chan, wf)


if __name__ == "__main__":
    unittest.main()
