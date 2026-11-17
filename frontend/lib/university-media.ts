/** Real university photographs with checked creator and licence provenance.
 * Local files are unchanged Commons originals/thumbnails; full asset records,
 * hashes and source links are retained in /universities/attributions.json.
 * Display the credit, source and licence link wherever these images are shown.
 */
export type UniversityMedia = {
  image?: string;
  imageAlt?: string;
  logo?: string;
  logoAlt?: string;
  sourceUrl: string;
  credit?: string;
  license?: string;
  licenseUrl?: string;
  creatorUrl?: string;
};

export const universityMedia: Readonly<Record<string, UniversityMedia>> = {
  "The University of Manchester": {
    "image": "/universities/manchester.jpg",
    "imageAlt": "University of Manchester historic buildings on Oxford Road",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:The_University_Of_Manchester_Oxford_Road.jpg",
    "credit": "MichaelDavidBeckwith / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:MichaelDavidBeckwith"
  },
  "University of Oxford": {
    "image": "/universities/oxford.jpg",
    "imageAlt": "Radcliffe Camera at the University of Oxford, viewed from the northwest",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Radcliffe_Camera_Oxford_2018_03.jpg",
    "credit": "Julian Herzog / Wikimedia Commons",
    "license": "CC BY 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Julian_Herzog"
  },
  "University of Cambridge": {
    "image": "/universities/cambridge.jpg",
    "imageAlt": "King’s College Chapel and Gibbs Building, University of Cambridge",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:20130215_Kings_College_Chapel_Hi-res_01.jpg",
    "credit": "Dmitry Tonkonog / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Heuschrecke"
  },
  "University College London": {
    "image": "/universities/ucl.jpg",
    "imageAlt": "Wilkins Building and main quadrangle at University College London",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wilkins_Building_1,_UCL,_London_-_Diliff.jpg",
    "credit": "Diliff / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Diliff"
  },
  "The University of Edinburgh": {
    "image": "/universities/edinburgh.jpg",
    "imageAlt": "Old College courtyard at the University of Edinburgh",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Old_College,_Edinburgh_University.jpg",
    "credit": "Chrysi Chrysochou / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "The University of Sheffield": {
    "image": "/universities/sheffield.jpg",
    "imageAlt": "Firth Court at the University of Sheffield",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Firth_Court_070416.jpg",
    "credit": "Paolo Margari from Sheffield, United Kingdom / Italy / Wikimedia Commons",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "creatorUrl": "https://www.flickr.com/people/97544179@N00"
  },
  "University of Southampton": {
    "image": "/universities/southampton.jpg",
    "imageAlt": "Rainbow over Hartley Library at the University of Southampton",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Hartley_Library_Rainbow.jpg",
    "credit": "Plug cryostat / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en"
  },
  "University of Bristol": {
    "image": "/universities/bristol.jpg",
    "imageAlt": "Wills Memorial Building at the University of Bristol",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wills_Memorial_Building_001.jpg",
    "credit": "Hamburg103a / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "University of Leeds": {
    "image": "/universities/leeds.jpg",
    "imageAlt": "Parkinson Building at the University of Leeds",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Parkinson_Building,_Leeds_University,_England-12Sept2010.jpg",
    "credit": "Tim Green from Bradford / Wikimedia Commons",
    "license": "CC BY 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/2.0",
    "creatorUrl": "https://www.flickr.com/photos/93416311@N00"
  },
  "The University of Melbourne": {
    "image": "/universities/melbourne.jpg",
    "imageAlt": "Old Arts Building at the University of Melbourne, Parkville campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Old_Arts_Building._Parkville_Campus_of_University_of_Melbourne_(cropped).JPG",
    "credit": "Polly clip; source crop by SlimVirgin / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "Monash University": {
    "image": "/universities/monash.jpg",
    "imageAlt": "Woodside Building for Technology and Design at Monash University, Clayton campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Woodside_Building_for_Technology_and_Design,_Monash_University,_Clayton_campus.jpg",
    "credit": "Monash Information Technology / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "University of Helsinki": {
    "image": "/universities/helsinki.jpg",
    "imageAlt": "Korona building at the University of Helsinki, Viikki campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Infokeskus_Korona_1999.jpg",
    "credit": "Kulttuurinavigaattori / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Kulttuurinavigaattori"
  },
  "The University of British Columbia": {
    "image": "/universities/ubc.jpg",
    "imageAlt": "Irving K. Barber Learning Centre at the University of British Columbia, Vancouver campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Irving_K_Barber_01.jpg",
    "credit": "Xicotencatl / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Xicotencatl"
  },
  "Princeton University": {
    "image": "/universities/princeton.jpg",
    "imageAlt": "Nassau Hall at Princeton University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Nassau_Hall_-_Princeton_University_-_Princeton,_NJ_-_DSC00807.jpg",
    "credit": "Daderot / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Daderot"
  },
  "University of Glasgow": {
    "image": "/universities/glasgow.jpg",
    "imageAlt": "Wolfson Medical School Building at the University of Glasgow",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wolfson_Medical_School_Building,_University_of_Glasgow_-_geograph.org.uk_-_6195941.jpg",
    "credit": "Mark Anderson / Wikimedia Commons",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "creatorUrl": "https://www.geograph.org.uk/profile/760"
  },
  "University of Liverpool": {
    "image": "/universities/liverpool.jpg",
    "imageAlt": "Victoria Building at the University of Liverpool",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Victoria_Building,_University_of_Liverpool_2019.jpg",
    "credit": "Rodhullandemu / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Rodhullandemu"
  },
  "University of Nottingham": {
    "image": "/universities/nottingham.jpg",
    "imageAlt": "Trent Building at the University of Nottingham in snow",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_Park_MMB_%C2%AB76_Trent_Building.jpg",
    "credit": "mattbuck / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Mattbuck"
  },
  "The University of Sydney": {
    "image": "/universities/sydney.jpg",
    "imageAlt": "Main Quadrangle at the University of Sydney",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:SydneyUniversity_MainQuadrangle_panorama_270.jpg",
    "credit": "Toby Hudson / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:99of9"
  },
  "UNSW Sydney": {
    "image": "/universities/unsw.jpg",
    "imageAlt": "Main Walkway at UNSW Sydney, Kensington campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Main_Walkway,_Lower_campus_UNSW.jpg",
    "credit": "J Bar / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0/",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:J_Bar"
  },
  "The University of Queensland": {
    "image": "/universities/queensland.jpg",
    "imageAlt": "Steele Building and Great Court at the University of Queensland",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:UQ-SteeleBldg800.jpg",
    "credit": "Gaz / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0/",
    "creatorUrl": "https://en.wikipedia.org/wiki/User:Gaz"
  },
  "The Australian National University": {
    "image": "/universities/anu.jpg",
    "imageAlt": "Pond at University House, Australian National University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Pond_at_University_House_at_the_ANU_September_2017.jpg",
    "credit": "Nick-D / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Nick-D"
  },
  "Deakin University": {
    "image": "/universities/deakin.jpg",
    "imageAlt": "Deakin University Burwood campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Deakin_University_Burwood_Campus.jpg",
    "credit": "Donaldytong / Wikimedia Commons",
    "license": "Public domain",
    "licenseUrl": "https://commons.wikimedia.org/wiki/File:Deakin_University_Burwood_Campus.jpg#Licensing",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Donaldytong"
  },
  "University of Auckland": {
    "image": "/universities/auckland.jpg",
    "imageAlt": "Clock Tower building at the University of Auckland",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Auckland_Clock_Tower.jpg",
    "credit": "Colin Rose from Montreal, Canada / Wikimedia Commons",
    "license": "CC BY 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/2.0",
    "creatorUrl": "https://www.flickr.com/people/73416633@N00"
  },
  "University of Otago": {
    "image": "/universities/otago.jpg",
    "imageAlt": "Clocktower Building at the University of Otago, Dunedin",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Otago.jpg",
    "credit": "Ulrich Lange, Dunedin, New Zealand / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "Massey University": {
    "image": "/universities/massey.jpg",
    "imageAlt": "Massey University Manawatū campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Massey_University_Manawat%C5%AB_campus_2010.jpg",
    "credit": "Massey University / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "McGill University": {
    "image": "/universities/mcgill.jpg",
    "imageAlt": "Arts Building at McGill University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Arts_Building,_McGill_University,_Aug_31_2022.jpg",
    "credit": "D. Benjamin Miller / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en"
  },
  "University of Toronto": {
    "image": "/universities/toronto.jpg",
    "imageAlt": "University College main building, University of Toronto, St. George campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Toronto_university.jpg",
    "credit": "Xinli2 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "University of Alberta": {
    "image": "/universities/alberta.jpg",
    "imageAlt": "Old Arts Building at the University of Alberta, lit at night",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Alberta%27s_Old_Arts_Building,_August_2024.jpg",
    "credit": "Ansony89 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Ansony89"
  },
  "University of Waterloo": {
    "image": "/universities/waterloo.jpg",
    "imageAlt": "Dana Porter Library at the University of Waterloo",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Dana_Porter_Library_-_Waterloo,_ON.jpg",
    "credit": "JFVoll / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:JFVoll"
  },
  "University of Ottawa": {
    "image": "/universities/ottawa.jpg",
    "imageAlt": "Tabaret Hall at the University of Ottawa",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Tabaret_Hall_Ottawa_2014.jpg",
    "credit": "JustSomePics / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:JustSomePics"
  },
  "University of California, Berkeley": {
    "image": "/universities/berkeley.jpg",
    "imageAlt": "Doe Memorial Library and Sather Tower at the University of California, Berkeley",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:UCBerkeleyCampus.jpg",
    "credit": "brainchildvn on Flickr / Wikimedia Commons",
    "license": "CC BY 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/2.0",
    "creatorUrl": "https://www.flickr.com/photos/brainchildvn/"
  },
  "Harvard University": {
    "image": "/universities/harvard.jpg",
    "imageAlt": "Memorial Hall at Harvard University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Harvard_University_Memorial_Hall_far.jpg",
    "credit": "Ryan Pflaum / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "Indiana University Bloomington": {
    "image": "/universities/indiana.jpg",
    "imageAlt": "Sample Gates at Indiana University Bloomington",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Indiana_University_Bloomington_Sample_Gates_-_panoramio.jpg",
    "credit": "SUZUKI Hironobu / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://web.archive.org/web/20161010041056/http://www.panoramio.com/user/178725?with_photo_id=911121"
  },
  "University of Wisconsin-Madison": {
    "image": "/universities/wisconsin.jpg",
    "imageAlt": "Bascom Hill at the University of Wisconsin-Madison",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Wisconsin%E2%80%93Madison_August_2022_16_(Bascom_Hill).jpg",
    "credit": "Michael Barera / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Michael_Barera"
  },
  "Boston University": {
    "image": "/universities/boston.jpg",
    "imageAlt": "Marsh Chapel and Marsh Plaza at Boston University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Marsh_Chapel.jpg",
    "credit": "Brian Chang-Yun Hsu / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Hsuc"
  },
  "ETH Zurich": {
    "image": "/universities/eth.jpg",
    "imageAlt": "Main building of ETH Zurich",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Z%C3%BCrich_ETH,_Federal_Institute_of_Technology_Building_(Ank_Kumar)_05.jpg",
    "credit": "Ank Kumar / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Ank_gsx"
  },
  "EPFL": {
    "image": "/universities/epfl.jpg",
    "imageAlt": "Rolex Learning Center at EPFL, lit at night",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Rolex_Learning_center.jpg",
    "credit": "Mikado1201 / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Mikado1201"
  },
  "Delft University of Technology": {
    "image": "/universities/delft.jpg",
    "imageAlt": "Library building at Delft University of Technology",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:TU-Delft-Bibl-5.jpg",
    "credit": "Nol Aders / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Nol_Aders"
  },
  "Aalto University": {
    "image": "/universities/aalto.jpg",
    "imageAlt": "Aalto University Undergraduate Centre, Otaniemi campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Otaniemi,Espoo,_Aalto_University.jpg",
    "credit": "Ranerana / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "KTH Royal Institute of Technology": {
    "image": "/universities/kth.jpg",
    "imageAlt": "Main Building of KTH Royal Institute of Technology",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Main_Building,_KTH_Royal_Institute_of_Technology,_June_29_2023.jpg",
    "credit": "Jason Li / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "University of Bonn": {
    "image": "/universities/bonn.jpg",
    "imageAlt": "Main building of the University of Bonn, viewed from the south",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Universit%C3%A4t_Bonn.jpg",
    "credit": "Thomas Wolf (Der Wolf im Wald) / Wikimedia Commons",
    "license": "CC BY-SA 2.5",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.5",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Der_Wolf_im_Wald"
  },
  "University of Bologna": {
    "image": "/universities/bologna.jpg",
    "imageAlt": "Palazzo Poggi courtyard at the University of Bologna",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Bologna_-_Palazzo_Poggi_3399.jpg",
    "credit": "Phyrexian / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Phyrexian"
  },
  "National University of Singapore": {
    "image": "/universities/nus.jpg",
    "imageAlt": "Manasseh Meyer Building at the National University of Singapore, Bukit Timah campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Manasseh_Meyer_Building,_National_University_of_Singapore_Bukit_Timah_Campus,_October_2025.jpg",
    "credit": "GoAheadFan95 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "Nanyang Technological University": {
    "image": "/universities/ntu.jpg",
    "imageAlt": "Interior of the Library Outpost at Nanyang Technological University, Singapore",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:2016-08-18_Nanyang_Technological_University_Library_Outpost_SG_WMN0001.jpg",
    "credit": "WNakamura / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:WNakamura"
  },
  "The University of Hong Kong": {
    "image": "/universities/hku.jpg",
    "imageAlt": "Main Building and clock tower at the University of Hong Kong",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Main_Building_of_the_University_of_Hong_Kong_and_clock_tower.JPG",
    "credit": "Adon3465 / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "The Chinese University of Hong Kong": {
    "image": "/universities/cuhk.jpg",
    "imageAlt": "Interior of Li Ping Medical Library, Chinese University of Hong Kong",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Li_Ping_Medical_Library.jpg",
    "credit": "Nv7801 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Nv7801"
  },
  "Nagoya University": {
    "image": "/universities/nagoya.jpg",
    "imageAlt": "Toyoda Auditorium at Nagoya University, Higashiyama campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Nagoya_University_dk4591.jpg",
    "credit": "DrKssn / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:DrKssn"
  },
  "Uppsala University": {
    "image": "/universities/uppsala.jpg",
    "imageAlt": "Main building of Uppsala University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Universitas_Regia_Upsaliensis.jpg",
    "credit": "David Castor / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Dcastor"
  },
  "Trinity College Dublin": {
    "image": "/universities/dublin.jpg",
    "imageAlt": "Campanile at Trinity College Dublin",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Trinity_College_Dublin_-_campanile_-_geograph.org.uk_-_6040099.jpg",
    "credit": "N Chadwick / Wikimedia Commons",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "creatorUrl": "https://www.geograph.org.uk/profile/3101"
  },
  "Lund University": {
    "image": "/universities/lund.jpg",
    "imageAlt": "Main university building at Lund University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Lunds_universitetshus.jpg",
    "credit": "Loue1111 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  }
};
