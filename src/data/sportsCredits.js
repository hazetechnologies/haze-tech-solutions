// Photo and film credits of the Haze Sports reels. The open licences ask for the
// maker, the source, the licence and the changes, so keep every field.
const LICENSES = {
  'CC BY-SA 2.0': 'https://creativecommons.org/licenses/by-sa/2.0/',
  'CC BY-SA 4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
  'CC BY 2.0': 'https://creativecommons.org/licenses/by/2.0/',
  'CC BY 3.0': 'https://creativecommons.org/licenses/by/3.0/',
  'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
  CC0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'Public Domain Mark': 'https://creativecommons.org/publicdomain/mark/1.0/',
  'Public domain, U.S. government work': 'https://www.usa.gov/government-copyright',
}
const credit = (what, by, license, url) => ({ what, by, license, url, licenseUrl: LICENSES[license] })
const commons = (file) => `https://commons.wikimedia.org/wiki/File:${file}`

const HUBBARD = [
  credit('Chuba Hubbard on the sideline, photo, 2021', 'All-Pro Reels', 'CC BY-SA 2.0', commons('Chuba_Hubbard.jpg')),
  credit('Chuba Hubbard, number 30, photo, 2021', 'All-Pro Reels', 'CC BY-SA 2.0', commons('Chuba_Hubbard_(cropped).jpg')),
]
const STADIUM = credit("Panthers' stadium, photo, 2015", 'HangingCurve', 'CC BY-SA 4.0', commons('BofAStadium2015.JPG'))
const PRO_BOWL = credit('2024 Pro Bowl stadium and flyover, film', 'Chief of Army Reserve', 'Public Domain Mark', 'https://www.flickr.com/photos/chiefarmyreserve/53510725004/')

export const CREDITS_NOTE = 'Changes: photos and films were cropped, zoomed and color adjusted, films were shortened, and graphics were added. Our edited versions of the CC BY-SA material are shared under the same licenses. The appearance of U.S. Department of War (DoW) visual information does not imply or constitute DoW endorsement.'

export const KELCE_CREDITS = [
  credit('Travis Kelce pointing, photo, 2021', 'All-Pro Reels', 'CC BY-SA 2.0', commons('Travis_Kelce_(51615476986).jpg')),
  credit('Travis Kelce after a touchdown, photo, 2021', 'All-Pro Reels', 'CC BY-SA 2.0', commons('Travis_Kelce_(51616134324).jpg')),
  credit('Travis Kelce running, photo, 2021', 'All-Pro Reels', 'CC BY-SA 2.0', commons('Cole_Holcomb_chasing_Travis_Kelce_OCT2021_(cropped).jpg')),
  credit('Brock Bowers close up, photo, 2025', 'All-Pro Reels', 'CC BY-SA 4.0', commons('Brock_Bowers_(2025).jpg')),
  credit('Brock Bowers against Washington, photo, 2025', 'All-Pro Reels', 'CC BY-SA 4.0', commons('Brock_Bowers_vs_Washington_2025.jpg')),
  credit('Harold Fannin Jr., photo, 2026', 'Erik Drost', 'CC BY 4.0', commons('Harold_Fannin_Jr._2026_Cleveland_Browns_training_camp_(cropped).jpg')),
  credit('2023 victory parade, film', 'Let It Fly Media', 'CC BY 3.0', commons('Kansas_City_Chiefs_-_2023_Super_Bowl_Parade.webm')),
  credit('Chiefs against Buccaneers, film, 2024', 'Elisfkc', 'CC BY-SA 2.0', commons('Buccaneers_at_Chiefs_(54133058812)-DeAndre_Hopkins_Touchdown.webm')),
  credit('Chiefs stadium before kickoff, film, 2023', 'Larry Koester', 'CC BY 2.0', 'https://www.flickr.com/photos/larrywkoester/53282591917/'),
  credit('Training camp, film, 2022', 'Senior Airman Christina Carter, U.S. Air Force', 'Public domain, U.S. government work', 'https://www.dvidshub.net/video/854987/kansas-city-chiefs-host-military-appreciation-day-during-training-camp'),
]

export const HUBBARD_CREDITS = [
  ...HUBBARD,
  STADIUM,
  PRO_BOWL,
  credit('Jahmyr Gibbs, photo, 2026', 'Ck18102006', 'CC0', commons('JahmyrGibbs_(cropped).jpg')),
  credit('Christian McCaffrey, photo, 2026', 'All-Pro Reels', 'CC BY-SA 4.0', commons('Christian_McCaffrey_2026.jpg')),
  credit('Bijan Robinson, photo, 2025', 'All-Pro Reels', 'CC BY-SA 4.0', commons('Bijan_Robinson_2025.jpg')),
]

export const CAROLINA_CREDITS = [
  ...HUBBARD,
  STADIUM,
  PRO_BOWL,
  credit('Panthers defenders making a tackle, photo, 2021', 'All-Pro Reels', 'CC BY-SA 2.0', commons('WFT_at_Panthers_(51702863704).jpg')),
  credit('Bryce Young for Alabama, photo, 2021', 'University of Alabama', 'CC BY 3.0', commons('Bryce_Young_2021.jpg')),
  credit('Tetairoa McMillan, photo, 2026', 'MMG', 'CC BY 4.0', commons('Tetairoa_McMillan_Super_Bowl_LX_2026.png')),
  credit('Bryce Young at a fan event, film, 2024', 'Cpl. Jorge Borjas, U.S. Marine Corps', 'Public domain, U.S. government work', 'https://www.war.gov/Multimedia/Videos/videoid/930767/'),
]
