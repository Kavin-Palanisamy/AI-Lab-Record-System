import unittest

from app.verification.contents_parser import OcrLine, parse_contents

# Real PaddleOCR output (PP-OCRv6_medium, no unwarping) on the original 827x1280 contents photo.
RUN2 = [
 ("CONTENTS",1.0,(346,33,460,61)),("Date",1.0,(132,82,179,108)),("Name of the Experiment",1.0,(286,81,468,108)),
 ("Page",1.0,(567,74,616,106)),("Marks",1.0,(637,88,699,116)),("Sign with",1.0,(715,81,794,108)),
 ("S. No",.97,(60,87,108,121)),("No.",1.0,(570,97,610,125)),("Date",1.0,(730,102,780,130)),
 ("1) 21/7/26 v1 charactersis 05 SCR",.86,(59,165,518,211)),("17",.99,(571,180,623,211)),
 ("13",.99,(624,183,684,217)),("ey",.51,(709,170,815,224)),("and TRIAC",1.0,(199,205,339,244)),
 ("2) 281/7/26 V-I and transfer Charaneisnis 2 13",.85,(43,272,681,338)),("Of MOSFETFIGBT",.87,(181,321,457,367)),
 ("3) 4/8/26 Stepup chopper",.98,(33,390,428,448)),("65",1.0,(559,402,621,453)),
 ("stepdown chopper",.99,(188,438,439,491)),("13",.67,(632,438,675,473)),
 ("4) 11/8/26 Single Phase half and",.98,(16,507,497,572)),("41",.75,(536,536,588,579)),
 ("69",1.0,(625,530,675,568)),("fully controlled rectitier",.89,(161,550,512,619)),
 ("5) 18/8 /26 simulation of singl6 Phax 91,95 13",.92,(0,624,679,705)),
 ("half+ fully lontrolled",.94,(161,675,485,740)),("Converter",.97,(157,721,298,764)),
 ("11",.99,(320,1194,349,1223)),
]


class RealRun2(unittest.TestCase):
    def setUp(self):
        self.res = parse_contents([OcrLine(t, s, b) for t, s, b in RUN2], target_exp_no=3)
        self.rows = {r.serial: r for r in self.res.rows}

    def test_all_five_rows_found(self):
        self.assertEqual(sorted(self.rows), [1, 2, 3, 4, 5])
        self.assertNotIn("serial_gap_row_missed", self.res.flags)

    def test_clean_standalone_cells(self):
        self.assertEqual((self.rows[1].page_no, self.rows[1].marks), (17, 13.0))
        self.assertEqual((self.rows[3].page_no, self.rows[3].marks), (65, 13.0))

    def test_unreadable_things_stay_empty_and_flagged(self):
        self.assertIsNone(self.rows[2].date)
        self.assertIsNone(self.rows[2].page_no)
        self.assertIn("date_unreadable", self.rows[2].flags)
        self.assertEqual(self.rows[4].page_no, 41)
        self.assertEqual(self.rows[4].marks, 69.0)  # valid: full mark is 75

    def test_text_far_below_the_table_is_not_part_of_the_last_row(self):
        self.assertNotIn("11", self.rows[5].title.split())
        self.assertIn("Converter", self.rows[5].title)


if __name__ == "__main__":
    unittest.main()
